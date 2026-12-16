export const PAYMENT_DETAIL_SELECT = Object.freeze({
  id: true,
  invoiceId: true,
  type: true,
  amount: true,
  method: true,
  status: true,
  paidAt: true,
  expiredAt: true,
  createdAt: true,
  updatedAt: true,
  originalPaymentId: true,
  refundReason: true,
});

export function presentPayment(payment) {
  if (!payment) return null;
  const result = {
    id: payment.id,
    invoiceId: payment.invoiceId,
    type: payment.type,
    amount: Number(payment.amount),
    method: payment.method,
    status: payment.status,
    paidAt: payment.paidAt ?? null,
    expiredAt: payment.expiredAt ?? null,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
  if (payment.type === "REFUND") {
    result.originalPaymentId = payment.originalPaymentId;
    result.refundReason = payment.refundReason;
  }
  return result;
}

export const COLLECTION_PAYMENT_TYPES = Object.freeze([
  "DEPOSIT",
  "ROOM_PAYMENT",
  "SERVICE_PAYMENT",
]);

export function isCollectionPaymentType(type) {
  return COLLECTION_PAYMENT_TYPES.includes(type);
}

export const PAYMENT_STATUSES = Object.freeze(["PENDING", "SUCCESS", "FAILED"]);
export const PAYMENT_TYPES = Object.freeze([
  "DEPOSIT",
  "ROOM_PAYMENT",
  "SERVICE_PAYMENT",
  "REFUND",
]);

export class PaymentDomainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PaymentDomainError";
    this.code = code;
  }
}

export function positivePaymentId(value, field = "paymentId") {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new PaymentDomainError("INVALID_ID", `${field} must be a positive integer`);
  return id;
}

export function parsePaymentId(value) {
  return positivePaymentId(value, "paymentId");
}

export function mapPaymentError(error) {
  const statuses = {
    INVALID_ID: 400,
    INVALID_PAYMENT_STATUS: 400,
    PAYMENT_INVALID_STATUS: 400,
    REFUND_STATUS_REQUIRES_DEDICATED_FLOW: 400,
    PAYMENT_NOT_FOUND: 404,
  };
  return {
    status: statuses[error?.code] || 500,
    message: statuses[error?.code] ? error.message : "Internal server error",
  };
}
