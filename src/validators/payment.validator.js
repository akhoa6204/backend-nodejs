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
