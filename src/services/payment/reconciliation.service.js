import { confirmBookingInTransaction } from "../booking/confirm.service.js";
import { dispatchBookingConfirmationEmailIfNeeded } from "../../integrations/mail/booking-confirmation-email.js";
import { recalculateInvoice, toMoney } from "../invoice.service.js";
import { COLLECTION_PAYMENT_TYPES } from "../../constants/payment.constants.js";
import { PaymentDomainError, positivePaymentId } from "../../validators/payment.validator.js";
import {
  bindProviderEvent,
  findProviderEventByIdentity,
  findProviderEventByPayment,
  providerEventIdentity,
  ProviderEventConflictError,
} from "./provider-event.service.js";
import { invalidateCompetingPendingCollectionPayments } from "./payment.service.js";

const SEPAY_PAYMENT_TYPES = COLLECTION_PAYMENT_TYPES;

function reconciliationResult(outcome, reason, payment, extra = {}) {
  return {
    outcome,
    reason,
    provider: "SEPAY",
    paymentId: payment?.id ?? extra.paymentId,
    invoiceId: payment?.invoiceId ?? extra.invoiceId,
    bookingId: payment?.invoice?.bookingId
      ?? payment?.invoice?.booking?.id
      ?? extra.bookingId,
    resultingStatus: payment?.status,
    providerTransactionId: extra.providerTransactionId,
  };
}

export async function reconcileSePayPayment(
  client,
  event,
  {
    now = new Date(),
    expectedAccountNumber = process.env.SEPAY_BANK_ACCOUNT,
    accountScope = process.env.SEPAY_INBOUND_ACCOUNT_SCOPE || "PRIMARY_INBOUND",
    sendConfirmationEmail,
  } = {},
) {
  if (!client?.payment?.findUnique || !client?.$transaction) {
    throw new PaymentDomainError(
      "INVALID_PRISMA_CLIENT",
      "Prisma client cannot reconcile SePay Payment",
    );
  }

  const paymentId = positivePaymentId(event?.paymentId, "paymentId");
  const providerTransactionId = String(event?.providerTransactionId ?? "");
  if (!/^\d+$/.test(providerTransactionId) || providerTransactionId === "0") {
    throw new PaymentDomainError(
      "INVALID_PROVIDER_TRANSACTION_ID",
      "Invalid provider transaction id",
    );
  }

  const receivedAt = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(receivedAt.getTime())) {
    throw new PaymentDomainError("INVALID_WEBHOOK_TIME", "Invalid webhook receipt time");
  }

  if (typeof expectedAccountNumber !== "string" || !expectedAccountNumber.trim()) {
    throw new PaymentDomainError(
      "SEPAY_ACCOUNT_NOT_CONFIGURED",
      "SePay receiving account is not configured",
    );
  }

  if (event?.accountNumber !== expectedAccountNumber.trim()) {
    return reconciliationResult("IGNORED", "ACCOUNT_MISMATCH", null, {
      paymentId,
      providerTransactionId,
    });
  }
  const identity = providerEventIdentity({
    accountScope,
    direction: "in",
    providerTransactionId,
  });

  const locator = await client.payment.findUnique({
    where: { id: paymentId },
    select: {
      invoiceId: true,
      invoice: { select: { bookingId: true } },
    },
  });

  if (!locator) {
    return reconciliationResult("IGNORED", "PAYMENT_NOT_FOUND", null, {
      paymentId,
      providerTransactionId,
    });
  }

  try {
    const confirmationSignal = { newlyConfirmed: false, confirmedBookingId: null };
    const result = await client.$transaction(async (tx) => {
      const bookingId = locator.invoice.bookingId;
      const invoiceId = locator.invoiceId;

      await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${bookingId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM Invoice WHERE id = ${invoiceId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM Payment WHERE id = ${paymentId} FOR UPDATE`;

      const payment = await tx.payment.findUnique({
        where: { id: paymentId },
        include: { invoice: { include: { booking: true } } },
      });

      if (!payment || payment.invoiceId !== invoiceId || payment.invoice.bookingId !== bookingId) {
        return reconciliationResult("IGNORED", "PAYMENT_NOT_FOUND", null, {
          paymentId,
          invoiceId,
          bookingId,
          providerTransactionId,
        });
      }

      const existingEvent = await findProviderEventByIdentity(tx, identity);
      if (existingEvent) {
        return reconciliationResult(
          existingEvent.paymentId === paymentId ? "DUPLICATE" : "IGNORED",
          existingEvent.paymentId === paymentId
            ? "ALREADY_PROCESSED"
            : "PROVIDER_TRANSACTION_CONFLICT",
          payment,
          { providerTransactionId },
        );
      }

      const paymentEvent = await findProviderEventByPayment(tx, paymentId);
      if (paymentEvent) {
        return reconciliationResult("IGNORED", "PAYMENT_PROVIDER_EVENT_CONFLICT", payment, {
          providerTransactionId,
        });
      }

      if (payment.method !== "TRANSFER") {
        return reconciliationResult("IGNORED", "UNSUPPORTED_PAYMENT_METHOD", payment, {
          providerTransactionId,
        });
      }

      if (!SEPAY_PAYMENT_TYPES.includes(payment.type)) {
        return reconciliationResult("IGNORED", "UNSUPPORTED_PAYMENT_TYPE", payment, {
          providerTransactionId,
        });
      }

      if (!toMoney(payment.amount, "payment.amount").equals(toMoney(event.amount, "transferAmount"))) {
        return reconciliationResult("IGNORED", "AMOUNT_MISMATCH", payment, {
          providerTransactionId,
        });
      }

      if (payment.status === "FAILED") {
        return reconciliationResult("IGNORED", "PAYMENT_FAILED", payment, {
          providerTransactionId,
        });
      }

      if (payment.status === "SUCCESS") {
        const recalculation = await recalculateInvoice(tx, invoiceId);
        await invalidateCompetingPendingCollectionPayments(tx, {
          invoiceId,
          successfulPaymentId: paymentId,
          remainingAmount: recalculation.remainingAmount,
        });
        await bindProviderEvent(tx, { identity, paymentId, receivedAt });
        return reconciliationResult("PROCESSED", "MANUAL_SUCCESS_BOUND", {
          ...payment,
          invoice: payment.invoice,
        }, { providerTransactionId });
      }

      if (payment.status !== "PENDING") {
        return reconciliationResult("IGNORED", "PAYMENT_STATUS_INELIGIBLE", payment, {
          providerTransactionId,
        });
      }

      const updatedPayment = await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: "SUCCESS",
          paidAt: receivedAt,
        },
      });

      if (payment.invoice.status === "PENDING") {
        await tx.invoice.update({
          where: { id: invoiceId },
          data: { status: "ACTIVE" },
        });
      }

      if (
        payment.invoice.booking.status === "PENDING"
        && !["CANCELLED", "DONE"].includes(payment.invoice.status)
      ) {
        await confirmBookingInTransaction(tx, bookingId, confirmationSignal);
      }

      const recalculation = await recalculateInvoice(tx, invoiceId);
      await invalidateCompetingPendingCollectionPayments(tx, {
        invoiceId,
        successfulPaymentId: updatedPayment.id,
        remainingAmount: recalculation.remainingAmount,
      });
      await bindProviderEvent(tx, { identity, paymentId, receivedAt });
      return reconciliationResult("PROCESSED", "PAYMENT_RECONCILED", {
        ...updatedPayment,
        invoice: payment.invoice,
      }, {
        providerTransactionId,
        invoice: recalculation.invoice,
      });
    });
    await dispatchBookingConfirmationEmailIfNeeded(confirmationSignal, {
      ...(sendConfirmationEmail ? { send: sendConfirmationEmail } : {}),
    });
    return result;
  } catch (error) {
    if (error instanceof ProviderEventConflictError) {
      return reconciliationResult("IGNORED", error.code, null, {
        paymentId, providerTransactionId,
      });
    }
    if (error?.code !== "P2002") throw error;

    const ownerEvent = await findProviderEventByIdentity(client, identity);
    if (ownerEvent) {
      const owner = await client.payment.findUnique({
        where: { id: ownerEvent.paymentId },
        select: { id: true, invoiceId: true, status: true },
      });
      return reconciliationResult(
        ownerEvent.paymentId === paymentId ? "DUPLICATE" : "IGNORED",
        ownerEvent.paymentId === paymentId
          ? "CONCURRENT_DUPLICATE"
          : "PROVIDER_TRANSACTION_CONFLICT",
        owner,
        { paymentId, providerTransactionId },
      );
    }

    const paymentEvent = await findProviderEventByPayment(client, paymentId);
    if (paymentEvent) {
      return reconciliationResult("IGNORED", "PAYMENT_PROVIDER_EVENT_CONFLICT", null, {
        paymentId,
        providerTransactionId,
      });
    }
    throw error;
  }
}
