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
