import { Prisma } from "@prisma/client";
import { calculatePaymentAccounting, toMoney } from "../invoice.service.js";
import { COLLECTION_PAYMENT_TYPES } from "../../constants/payment.constants.js";
import {
  bindProviderEvent,
  findProviderEventByIdentity,
  providerEventIdentity,
  ProviderEventConflictError,
} from "./provider-event.service.js";

export { COLLECTION_PAYMENT_TYPES } from "../../constants/payment.constants.js";

export class RefundDomainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RefundDomainError";
    this.code = code;
  }
}

function positiveId(value, field) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RefundDomainError("INVALID_ID", `${field} must be a positive integer`);
  }
  return id;
}

function moneySum(payments, predicate) {
  return payments.reduce(
    (total, payment) => predicate(payment)
      ? total.plus(toMoney(payment.amount, "payment.amount"))
      : total,
    toMoney(0),
  ).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

export function calculateRefundBalances(payments = []) {
  const {
    grossCollected,
    refundedAmount: successfulRefunded,
    reservedRefund,
  } = calculatePaymentAccounting(payments);
  const refundableBalance = Prisma.Decimal.max(
    grossCollected.minus(successfulRefunded).minus(reservedRefund),
    0,
  ).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

  return { grossCollected, successfulRefunded, reservedRefund, refundableBalance };
}

export function calculateOriginalPaymentRefundableBalance(
  originalPayment,
  linkedRefunds = [],
) {
  const originalAmount = toMoney(originalPayment?.amount, "originalPayment.amount");
  const committed = moneySum(
    linkedRefunds,
    (payment) => payment?.type === "REFUND"
      && (originalPayment?.id == null
        || Number(payment.originalPaymentId) === Number(originalPayment.id))
      && ["PENDING", "SUCCESS"].includes(payment.status),
  );
  return Prisma.Decimal.max(originalAmount.minus(committed), 0)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

export async function reserveCancellationRefundsInTransaction(tx, {
  invoiceId,
  createdByUserId,
  reason,
  now = new Date(),
  maxAmount = null,
}) {
  // Optional cap on the total refunded (late cancellation keeps part of what was paid).
  let budget = maxAmount == null ? null : toMoney(maxAmount, "maxAmount");
  const originals = await tx.payment.findMany({
    where: { invoiceId, type: { in: ["DEPOSIT", "ROOM_PAYMENT"] }, status: "SUCCESS" },
    orderBy: { id: "asc" },
    select: { id: true, invoiceId: true, type: true, status: true, amount: true },
  });
  const created = [];
  for (const candidate of originals) {
    await tx.$queryRaw`SELECT id FROM Payment WHERE id = ${candidate.id} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM Payment WHERE original_payment_id = ${candidate.id} AND type = 'REFUND' ORDER BY id ASC FOR UPDATE`;
    const original = await tx.payment.findUnique({
      where: { id: candidate.id },
      select: { id: true, invoiceId: true, type: true, status: true, amount: true },
    });
    if (!original
      || original.invoiceId !== invoiceId
      || !["DEPOSIT", "ROOM_PAYMENT"].includes(original.type)
      || original.status !== "SUCCESS") continue;
    const linked = await tx.payment.findMany({ where: { originalPaymentId: original.id, type: "REFUND" } });
    let amount = calculateOriginalPaymentRefundableBalance(original, linked);
    if (budget) {
      amount = Prisma.Decimal.min(amount, budget);
      budget = budget.minus(amount);
    }
    if (amount.lessThanOrEqualTo(0)) continue;
    created.push(await tx.payment.create({ data: {
      invoiceId,
      originalPaymentId: original.id,
      createdByUserId,
      type: "REFUND",
      amount,
      method: "TRANSFER",
      status: "PENDING",
      refundReason: reason,
      refundProcessingStatus: "QUEUED",
      refundNextAttemptAt: now,
      expiredAt: null,
    } }));
  }
  return created;
}

export async function claimQueuedRefund(client, { refundId, now = new Date(), leaseMs = 300000 }) {
  const claimedUntil = new Date(now.getTime() + leaseMs);
  const result = await client.payment.updateMany({
    where: {
      id: Number(refundId), type: "REFUND", status: "PENDING",
      OR: [
        { refundProcessingStatus: { in: ["QUEUED", "RETRYABLE"] }, refundNextAttemptAt: { lte: now } },
        { refundProcessingStatus: "PROCESSING", refundClaimedUntil: { lte: now } },
      ],
    },
    data: {
      refundProcessingStatus: "PROCESSING",
      refundClaimedUntil: claimedUntil,
      refundAttemptCount: { increment: 1 },
    },
  });
  return result.count === 1;
}

export function normalizeRefundReason(value) {
  const reason = typeof value === "string" ? value.trim() : "";
  if (!reason) {
    throw new RefundDomainError(
      "REFUND_REASON_REQUIRED",
      "Refund reason is required",
    );
  }
  return reason;
}

export function validateRefundCreation({
  amount,
  expectedInvoiceId,
  originalPayment,
  invoicePayments = [],
  linkedRefunds = [],
  refundReason,
}) {
  let requestedAmount;
  try {
    requestedAmount = toMoney(amount, "refund.amount");
  } catch {
    throw new RefundDomainError(
      "INVALID_REFUND_AMOUNT",
      "Refund amount must be a finite Decimal",
    );
  }
  if (requestedAmount.lessThanOrEqualTo(0)) {
    throw new RefundDomainError(
      "INVALID_REFUND_AMOUNT",
      "Refund amount must be greater than zero",
    );
  }
  if (!originalPayment) {
    throw new RefundDomainError(
      "ORIGINAL_PAYMENT_REQUIRED",
      "Original Payment is required",
    );
  }
  if (Number(originalPayment.invoiceId) !== Number(expectedInvoiceId)) {
    throw new RefundDomainError(
      "ORIGINAL_PAYMENT_NOT_FOUND",
      "Original Payment was not found for this Invoice",
    );
  }
  if (!COLLECTION_PAYMENT_TYPES.includes(originalPayment.type)) {
    throw new RefundDomainError(
      "INVALID_ORIGINAL_PAYMENT_TYPE",
      "Original Payment must be a collection Payment",
    );
  }
  if (originalPayment.status !== "SUCCESS") {
    throw new RefundDomainError(
      "ORIGINAL_PAYMENT_NOT_SUCCESSFUL",
      "Original Payment must be successful",
    );
  }

  const reason = normalizeRefundReason(refundReason);
  const invoiceBalances = calculateRefundBalances(invoicePayments);
  const originalPaymentRefundableBalance =
    calculateOriginalPaymentRefundableBalance(originalPayment, linkedRefunds);

  if (requestedAmount.greaterThan(invoiceBalances.refundableBalance)
      || requestedAmount.greaterThan(originalPaymentRefundableBalance)) {
    throw new RefundDomainError(
      "REFUND_AMOUNT_EXCEEDS_BALANCE",
      "Refund amount exceeds refundable balance",
    );
  }

  return {
    amount: requestedAmount,
    refundReason: reason,
    ...invoiceBalances,
    originalPaymentRefundableBalance,
  };
}

export async function lockRefundCreationRows(
  tx,
  { bookingId, invoiceId, originalPaymentId },
) {
  if (!tx?.$queryRaw) {
    throw new RefundDomainError(
      "INVALID_TRANSACTION_CLIENT",
      "Transaction client cannot lock refund rows",
    );
  }
  const lockedBookingId = positiveId(bookingId, "bookingId");
  const lockedInvoiceId = positiveId(invoiceId, "invoiceId");
  const lockedOriginalPaymentId = positiveId(originalPaymentId, "originalPaymentId");

  await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${lockedBookingId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM Invoice WHERE id = ${lockedInvoiceId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM Payment WHERE id = ${lockedOriginalPaymentId} FOR UPDATE`;
  return tx.$queryRaw`
    SELECT id
    FROM Payment
    WHERE original_payment_id = ${lockedOriginalPaymentId}
      AND type = 'REFUND'
    ORDER BY id ASC
    FOR UPDATE
  `;
}

export function mapRefundError(error) {
  const errors = {
    INVALID_ID: 400,
    INVALID_REFUND_AMOUNT: 400,
    REFUND_REASON_REQUIRED: 400,
    INVALID_REFUND_METHOD: 400,
    ORIGINAL_PAYMENT_REQUIRED: 404,
    ORIGINAL_PAYMENT_NOT_FOUND: 404,
    INVALID_ORIGINAL_PAYMENT_TYPE: 400,
    ORIGINAL_PAYMENT_NOT_SUCCESSFUL: 409,
    REFUND_AMOUNT_EXCEEDS_BALANCE: 409,
    REFUND_NOT_FOUND: 404,
    INVALID_REFUND_TARGET: 400,
    REFUND_LINK_REQUIRED: 400,
    REFUND_INVOICE_MISMATCH: 409,
    REFUND_CASH_ONLY: 400,
    INVALID_REFUND_STATUS: 400,
    REFUND_TERMINAL_STATUS: 409,
  };
  return {
    status: errors[error?.code] || 500,
    message: errors[error?.code] ? error.message : "Internal server error",
  };
}

const REFUND_RESULT_SELECT = {
  id: true,
  invoiceId: true,
  originalPaymentId: true,
  type: true,
  amount: true,
  method: true,
  status: true,
  refundReason: true,
  paidAt: true,
  expiredAt: true,
  createdAt: true,
  updatedAt: true,
};

export async function completeCashRefund(client, {
  refundId: refundIdValue,
  status,
  now = new Date(),
}) {
  if (!client?.payment?.findUnique || !client?.$transaction) {
    throw new RefundDomainError(
      "INVALID_TRANSACTION_CLIENT",
      "Prisma client cannot update a refund",
    );
  }
  const refundId = positiveId(refundIdValue, "refundId");
  if (!["SUCCESS", "FAILED"].includes(status)) {
    throw new RefundDomainError(
      "INVALID_REFUND_STATUS",
      "Refund status must be SUCCESS or FAILED",
    );
  }

  const locator = await client.payment.findUnique({
    where: { id: refundId },
    select: {
      type: true,
      method: true,
      invoiceId: true,
      originalPaymentId: true,
      invoice: { select: { bookingId: true } },
    },
  });
  if (!locator) throw new RefundDomainError("REFUND_NOT_FOUND", "Refund not found");
  if (locator.type !== "REFUND") {
    throw new RefundDomainError("INVALID_REFUND_TARGET", "Payment is not a refund");
  }
  if (!locator.originalPaymentId) {
    throw new RefundDomainError("REFUND_LINK_REQUIRED", "Refund has no original Payment linkage");
  }
  if (locator.method !== "CASH") {
    throw new RefundDomainError("REFUND_CASH_ONLY", "Only CASH refunds can be completed manually");
  }

  return client.$transaction(async (tx) => {
    await lockRefundCreationRows(tx, {
      bookingId: locator.invoice.bookingId,
      invoiceId: locator.invoiceId,
      originalPaymentId: locator.originalPaymentId,
    });

    const refund = await tx.payment.findUnique({
      where: { id: refundId },
      select: {
        ...REFUND_RESULT_SELECT,
        originalPayment: {
          select: { id: true, invoiceId: true, type: true, status: true },
        },
      },
    });
    if (!refund || refund.type !== "REFUND") {
      throw new RefundDomainError("REFUND_NOT_FOUND", "Refund not found");
    }
    if (!refund.originalPaymentId || !refund.originalPayment) {
      throw new RefundDomainError("REFUND_LINK_REQUIRED", "Refund has no valid original Payment linkage");
    }
    if (refund.method !== "CASH") {
      throw new RefundDomainError("REFUND_CASH_ONLY", "Only CASH refunds can be completed manually");
    }
    if (refund.invoiceId !== locator.invoiceId
        || refund.originalPayment.invoiceId !== refund.invoiceId) {
      throw new RefundDomainError("REFUND_INVOICE_MISMATCH", "Refund and original Payment must belong to the same Invoice");
    }
    if (!COLLECTION_PAYMENT_TYPES.includes(refund.originalPayment.type)) {
      throw new RefundDomainError("INVALID_ORIGINAL_PAYMENT_TYPE", "Original Payment must be a collection Payment");
    }
    if (refund.originalPayment.status !== "SUCCESS") {
      throw new RefundDomainError("ORIGINAL_PAYMENT_NOT_SUCCESSFUL", "Original Payment must be successful");
    }
    if (refund.status === status) {
      const { originalPayment, ...result } = refund;
      return result;
    }
    if (refund.status !== "PENDING") {
      throw new RefundDomainError("REFUND_TERMINAL_STATUS", "Terminal refund status cannot be changed");
    }

    return tx.payment.update({
      where: { id: refundId },
      data: {
        status,
        paidAt: status === "SUCCESS" ? now : null,
      },
      select: REFUND_RESULT_SELECT,
    });
  });
}

function outboundResult(outcome, reason, refund, event) {
  return {
    outcome,
    reason,
    provider: "SEPAY",
    providerTransactionId: event?.providerTransactionId,
    refundPaymentId: refund?.id ?? event?.paymentId,
    originalPaymentId: refund?.originalPaymentId,
    invoiceId: refund?.invoiceId,
    bookingId: refund?.invoice?.bookingId,
    resultingStatus: refund?.status,
  };
}

export async function reconcileSePayRefund(client, event, {
  now = new Date(),
  expectedSourceAccount = process.env.SEPAY_REFUND_SOURCE_ACCOUNT,
  accountScope = process.env.SEPAY_REFUND_ACCOUNT_SCOPE,
} = {}) {
  if (!client?.payment?.findUnique || !client?.providerEvent?.findUnique || !client?.$transaction) {
    throw new RefundDomainError("INVALID_TRANSACTION_CLIENT", "Prisma client cannot reconcile a refund");
  }
  const refundId = positiveId(event?.paymentId, "refundPaymentId");
  if (typeof expectedSourceAccount !== "string" || !expectedSourceAccount.trim()) {
    throw new RefundDomainError("SEPAY_REFUND_ACCOUNT_NOT_CONFIGURED", "SePay refund source account is not configured");
  }
  if (event?.accountNumber !== expectedSourceAccount.trim()) {
    return outboundResult("IGNORED", "SOURCE_ACCOUNT_MISMATCH", null, event);
  }
  const receivedAt = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(receivedAt.getTime())) {
    throw new RefundDomainError("INVALID_WEBHOOK_TIME", "Invalid webhook receipt time");
  }
  const identity = providerEventIdentity({
    accountScope,
    direction: "out",
    providerTransactionId: event?.providerTransactionId,
  });
  const locator = await client.payment.findUnique({
    where: { id: refundId },
    select: { invoiceId: true, originalPaymentId: true, invoice: { select: { bookingId: true } } },
  });
  if (!locator) return outboundResult("IGNORED", "REFUND_NOT_FOUND", null, event);
  if (!locator.originalPaymentId) return outboundResult("IGNORED", "REFUND_LINK_REQUIRED", null, event);

  try {
    return await client.$transaction(async (tx) => {
      await lockRefundCreationRows(tx, {
        bookingId: locator.invoice.bookingId,
        invoiceId: locator.invoiceId,
        originalPaymentId: locator.originalPaymentId,
      });
      const refund = await tx.payment.findUnique({
        where: { id: refundId },
        include: {
          originalPayment: { select: { id: true, invoiceId: true, type: true, status: true } },
          invoice: { select: { bookingId: true, status: true, paidAt: true, paidAmount: true, remainingAmount: true } },
          providerEvent: { select: { id: true, providerTransactionId: true } },
        },
      });
      if (!refund || refund.type !== "REFUND") return outboundResult("IGNORED", "INVALID_REFUND_TARGET", refund, event);
      const existingEvent = await findProviderEventByIdentity(tx, identity);
      if (existingEvent) {
        return outboundResult(
          existingEvent.paymentId === refundId ? "DUPLICATE" : "IGNORED",
          existingEvent.paymentId === refundId ? "ALREADY_PROCESSED" : "PROVIDER_EVENT_PAYMENT_CONFLICT",
          refund,
          event,
        );
      }
      if (refund.providerEvent) return outboundResult("IGNORED", "PAYMENT_PROVIDER_EVENT_CONFLICT", refund, event);
      if (refund.method !== "TRANSFER") return outboundResult("IGNORED", "REFUND_TRANSFER_ONLY", refund, event);
      if (!refund.originalPayment || refund.originalPayment.invoiceId !== refund.invoiceId) {
        return outboundResult("IGNORED", "REFUND_INVOICE_MISMATCH", refund, event);
      }
      if (!COLLECTION_PAYMENT_TYPES.includes(refund.originalPayment.type)
          || refund.originalPayment.status !== "SUCCESS") {
        return outboundResult("IGNORED", "ORIGINAL_PAYMENT_NOT_SUCCESSFUL", refund, event);
      }
      if (!toMoney(refund.amount, "refund.amount").equals(toMoney(event?.amount, "transferAmount"))) {
        return outboundResult("IGNORED", "AMOUNT_MISMATCH", refund, event);
      }
      if (refund.status === "FAILED") return outboundResult("IGNORED", "REFUND_FAILED", refund, event);
      if (refund.status === "SUCCESS") return outboundResult("IGNORED", "REFUND_PROVIDER_EVENT_CONFLICT", refund, event);
      if (refund.status !== "PENDING") return outboundResult("IGNORED", "REFUND_STATUS_INELIGIBLE", refund, event);

      await bindProviderEvent(tx, { identity, paymentId: refundId, receivedAt });
      const updated = await tx.payment.update({
        where: { id: refundId },
        data: {
          status: "SUCCESS",
          paidAt: receivedAt,
          refundProcessingStatus: "COMPLETED",
          refundClaimedUntil: null,
          refundNextAttemptAt: null,
        },
        include: { invoice: { select: { bookingId: true } } },
      });
      return outboundResult("PROCESSED", "REFUND_RECONCILED", updated, event);
    });
  } catch (error) {
    if (!(error instanceof ProviderEventConflictError) && error?.code !== "P2002") throw error;
    const owner = await client.providerEvent.findUnique({
      where: { provider_accountScope_direction_providerTransactionId: identity },
      select: { paymentId: true },
    });
    return outboundResult(
      owner?.paymentId === refundId ? "DUPLICATE" : "IGNORED",
      owner?.paymentId === refundId ? "CONCURRENT_DUPLICATE" : "PROVIDER_EVENT_PAYMENT_CONFLICT",
      null,
      event,
    );
  }
}

export async function createRefundPayment(client, {
  originalPaymentId: originalPaymentIdValue,
  amount,
  method,
  refundReason,
  createdByUserId: createdByUserIdValue,
}) {
  if (!client?.payment?.findUnique || !client?.$transaction) {
    throw new RefundDomainError(
      "INVALID_TRANSACTION_CLIENT",
      "Prisma client cannot create a refund",
    );
  }
  const originalPaymentId = positiveId(originalPaymentIdValue, "paymentId");
  const createdByUserId = positiveId(createdByUserIdValue, "createdByUserId");
  if (!["CASH", "TRANSFER"].includes(method)) {
    throw new RefundDomainError(
      "INVALID_REFUND_METHOD",
      "Refund method must be CASH or TRANSFER",
    );
  }

  const locator = await client.payment.findUnique({
    where: { id: originalPaymentId },
    select: {
      invoiceId: true,
      invoice: { select: { bookingId: true } },
    },
  });
  if (!locator) {
    throw new RefundDomainError(
      "ORIGINAL_PAYMENT_NOT_FOUND",
      "Original Payment was not found",
    );
  }

  return client.$transaction(async (tx) => {
    await lockRefundCreationRows(tx, {
      bookingId: locator.invoice.bookingId,
      invoiceId: locator.invoiceId,
      originalPaymentId,
    });

    const originalPayment = await tx.payment.findUnique({
      where: { id: originalPaymentId },
      select: {
        id: true,
        invoiceId: true,
        type: true,
        status: true,
        amount: true,
        invoice: {
          select: {
            id: true,
            bookingId: true,
            payments: {
              select: {
                id: true,
                originalPaymentId: true,
                type: true,
                status: true,
                amount: true,
              },
            },
          },
        },
      },
    });
    if (!originalPayment
        || originalPayment.invoiceId !== locator.invoiceId
        || originalPayment.invoice.bookingId !== locator.invoice.bookingId) {
      throw new RefundDomainError(
        "ORIGINAL_PAYMENT_NOT_FOUND",
        "Original Payment was not found",
      );
    }

    const linkedRefunds = originalPayment.invoice.payments.filter(
      (payment) => payment.type === "REFUND"
        && payment.originalPaymentId === originalPaymentId,
    );
    const validation = validateRefundCreation({
      amount,
      expectedInvoiceId: locator.invoiceId,
      originalPayment,
      invoicePayments: originalPayment.invoice.payments,
      linkedRefunds,
      refundReason,
    });

    return tx.payment.create({
      data: {
        invoiceId: locator.invoiceId,
        originalPaymentId,
        createdByUserId,
        type: "REFUND",
        amount: validation.amount,
        method,
        status: "PENDING",
        refundReason: validation.refundReason,
        expiredAt: null,
      },
      select: {
        id: true,
        invoiceId: true,
        originalPaymentId: true,
        type: true,
        amount: true,
        method: true,
        status: true,
        refundReason: true,
        paidAt: true,
        expiredAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  });
}
