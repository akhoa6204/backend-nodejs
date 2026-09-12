const VIETQR_IMAGE_URL = "https://vietqr.app/img";

export class PaymentInitiationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "PaymentInitiationError";
    this.status = status;
  }
}

function requiredConfig(env, name) {
  const value = env[name];

  if (typeof value !== "string" || value.trim().length === 0) {
    throw new PaymentInitiationError("Payment initiation is not configured", 503);
  }

  return value.trim();
}

export function assertSePayTransferCheckoutEligible(payment, now = new Date()) {
  if (!payment) {
    throw new PaymentInitiationError("Không tìm thấy payment", 404);
  }

  if (payment.type === "REFUND") {
    throw new PaymentInitiationError("Payment hoàn tiền không thể tạo QR thanh toán");
  }

  if (payment.method !== "TRANSFER") {
    throw new PaymentInitiationError("Payment này không phải ONLINE");
  }

  if (payment.status !== "PENDING") {
    throw new PaymentInitiationError("Payment không ở trạng thái tạo link");
  }

  if (payment.expiredAt && new Date(payment.expiredAt) <= now) {
    throw new PaymentInitiationError("Payment đã hết hạn");
  }

  if (!payment.invoice) {
    throw new PaymentInitiationError("Payment không có hóa đơn");
  }

  return payment;
}

export function buildSePayBankTransferCheckout({
  paymentId,
  invoiceId,
  amount,
  env = process.env,
}) {
  if (!Number.isSafeInteger(paymentId) || paymentId <= 0) {
    throw new PaymentInitiationError("Invalid Payment identifier");
  }

  if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) {
    throw new PaymentInitiationError("Payment is not associated with an Invoice");
  }

  const transferAmount = Number(amount);
  if (!Number.isSafeInteger(transferAmount) || transferAmount <= 0) {
    throw new PaymentInitiationError("Payment amount must be a positive integer VND value");
  }

  const bankAccount = requiredConfig(env, "SEPAY_BANK_ACCOUNT");
  const bankCode = requiredConfig(env, "SEPAY_BANK_CODE");
  const transferReference = `DH${paymentId}`;

  const qrUrl = new URL(VIETQR_IMAGE_URL);
  qrUrl.searchParams.set("acc", bankAccount);
  qrUrl.searchParams.set("bank", bankCode);
  qrUrl.searchParams.set("amount", String(transferAmount));
  qrUrl.searchParams.set("des", transferReference);
  qrUrl.searchParams.set("template", "compact");
  qrUrl.searchParams.set("download", "false");

  const checkoutURL = qrUrl.toString();
  const fields = {
    payment_method: "BANK_TRANSFER",
    order_invoice_number: transferReference,
    order_amount: transferAmount,
    currency: "VND",
    order_description: transferReference,
    qr_url: checkoutURL,
    bank_code: bankCode,
    bank_account: bankAccount,
    transfer_reference: transferReference,
  };

  return {
    checkoutURL,
    fields,
    paymentId,
    invoiceId,
    qrUrl: checkoutURL,
    bankCode,
    bankAccount,
    amount: transferAmount,
    transferReference,
    transferDescription: transferReference,
  };
}

