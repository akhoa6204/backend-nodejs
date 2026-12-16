import { confirmBookingInTransaction } from "../booking/confirm.service.js";
import { dispatchBookingConfirmationEmailIfNeeded } from "../../integrations/mail/booking-confirmation-email.js";
import { recalculateInvoice, toMoney } from "../invoice.service.js";
import { COLLECTION_PAYMENT_TYPES } from "../../constants/payment.constants.js";
import { PaymentDomainError, positivePaymentId } from "../../validators/payment.validator.js";

export async function invalidateCompetingPendingCollectionPayments(
  tx,
  { invoiceId, successfulPaymentId, remainingAmount },
) {
  const settledAmount = toMoney(remainingAmount, "invoice.remainingAmount");
  if (settledAmount.greaterThan(0)) return { invalidatedCount: 0, paymentIds: [] };

  const paymentIds = (await tx.payment.findMany({
    where: {
      invoiceId: Number(invoiceId),
      id: { not: Number(successfulPaymentId) },
      status: "PENDING",
      type: { in: [...COLLECTION_PAYMENT_TYPES] },
    },
    select: { id: true },
    orderBy: { id: "asc" },
  })).map(({ id }) => id);

  for (const paymentId of paymentIds) {
    await tx.$queryRaw`SELECT id FROM Payment WHERE id = ${paymentId} FOR UPDATE`;
  }

  if (!paymentIds.length) return { invalidatedCount: 0, paymentIds };

  const result = await tx.payment.updateMany({
    where: {
      id: { in: paymentIds },
      invoiceId: Number(invoiceId),
      status: "PENDING",
      type: { in: [...COLLECTION_PAYMENT_TYPES] },
    },
    data: { status: "FAILED" },
  });

  return { invalidatedCount: result.count, paymentIds };
}

export async function updatePaymentStatus(
  client,
  paymentIdValue,
  status,
  { sendConfirmationEmail } = {},
) {
  const paymentId = positivePaymentId(paymentIdValue, "paymentId");
  if (!["SUCCESS", "FAILED"].includes(status))
    throw new PaymentDomainError("INVALID_PAYMENT_STATUS", "Invalid payment status");

  const locator = await client.payment.findUnique({
    where: { id: paymentId },
    select: {
      invoiceId: true,
      invoice: { select: { bookingId: true } },
    },
  });
  if (!locator)
    throw new PaymentDomainError("PAYMENT_NOT_FOUND", "Payment not found");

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
    if (!payment)
      throw new PaymentDomainError("PAYMENT_NOT_FOUND", "Payment not found");
    if (payment.type === "REFUND")
      throw new PaymentDomainError(
        "REFUND_STATUS_REQUIRES_DEDICATED_FLOW",
        "Refund status cannot be changed through the generic Payment endpoint",
      );
    if (payment.status === status) {
      const recalculation = await recalculateInvoice(tx, payment.invoiceId);
      if (status === "SUCCESS" && COLLECTION_PAYMENT_TYPES.includes(payment.type)) {
        await invalidateCompetingPendingCollectionPayments(tx, {
          invoiceId: payment.invoiceId,
          successfulPaymentId: payment.id,
          remainingAmount: recalculation.remainingAmount,
        });
      }
      return { payment, invoice: recalculation.invoice };
    }
    if (payment.status !== "PENDING")
      throw new PaymentDomainError(
        "PAYMENT_INVALID_STATUS",
        "Payment status is invalid",
      );

    const updatedPayment = await tx.payment.update({
      where: { id: paymentId },
      data: {
        status,
        paidAt: status === "SUCCESS" ? new Date() : null,
      },
    });

    if (status === "SUCCESS") {
      await tx.invoice.update({
        where: { id: payment.invoiceId },
        data: { status: "ACTIVE" },
      });
      if (payment.invoice.booking.status === "PENDING")
        await confirmBookingInTransaction(tx, bookingId, confirmationSignal);
    }

    const recalculation = await recalculateInvoice(tx, payment.invoiceId);
    if (status === "SUCCESS") {
      await invalidateCompetingPendingCollectionPayments(tx, {
        invoiceId: payment.invoiceId,
        successfulPaymentId: updatedPayment.id,
        remainingAmount: recalculation.remainingAmount,
      });
    }
    return { payment: updatedPayment, invoice: recalculation.invoice };
  });
  await dispatchBookingConfirmationEmailIfNeeded(confirmationSignal, {
    ...(sendConfirmationEmail ? { send: sendConfirmationEmail } : {}),
  });
  return result;
}
