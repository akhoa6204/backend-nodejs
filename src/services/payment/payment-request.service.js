import { prisma } from "../../config/prisma.js";
import { PAYMENT_DETAIL_SELECT, presentPayment } from "../../presenters/payment.presenter.js";
import { parsePaymentId } from "../../validators/payment.validator.js";
import { AppError } from "../../utils/app-error.js";
import { paymentExpiresAt } from "./expiration.service.js";
import { calculateInvoiceTotals } from "../invoice.service.js";
import { getSettingGroup } from "../setting.service.js";

const DEPOSIT_ROUNDING_UNIT = 1000;

/**
 * Online deposit = depositPercent (booking policy setting) of the amount the
 * guest owes, rounded up to the nearest 1.000 đ and never more than that amount.
 */
export function calculateDepositAmount(payableAmount, depositPercent) {
  const payable = Math.max(0, Number(payableAmount) || 0);
  const percent = Math.min(100, Math.max(0, Number(depositPercent) || 0));
  const raw = Math.ceil((payable * percent) / 100 / DEPOSIT_ROUNDING_UNIT) * DEPOSIT_ROUNDING_UNIT;
  return Math.min(payable, raw);
}
import {
  assertSePayTransferCheckoutEligible,
  buildSePayBankTransferCheckout,
} from "./initiation.service.js";

const invalid = (message) => new AppError("PAYMENT_REQUEST_INVALID", message, 400);

function parsePaymentIdOrThrow(rawId) {
  try {
    return parsePaymentId(rawId);
  } catch (error) {
    if (error?.code === "INVALID_ID") throw invalid("Payment id must be a positive integer");
    throw error;
  }
}

// ---- Customer -----------------------------------------------------------------

/** Customer creates the online deposit for their booking invoice. */
export async function createCustomerDeposit(body = {}) {
  const { invoiceId, type = "DEPOSIT", method = "TRANSFER" } = body;
  if (!invoiceId) throw invalid("Thiếu thông tin ID");
  if (type !== "DEPOSIT") throw invalid("Loại thanh toán không hợp lệ");
  if (method !== "TRANSFER") throw invalid("Loại thanh toán không hợp lệ");

  const invoice = await prisma.invoice.findUnique({
    where: { id: Number(invoiceId) },
    select: { id: true, discountAmount: true, taxRates: true, items: { select: { quantity: true, unitPrice: true, taxExempt: true } } },
  });
  if (!invoice) throw invalid("Không tồn tại hóa đơn");
  const { payableAmount } = calculateInvoiceTotals({
    items: invoice.items,
    discountAmount: invoice.discountAmount,
    taxRates: invoice.taxRates ?? null,
  });
  const { depositPercent } = await getSettingGroup("bookingPolicy");
  const amount = calculateDepositAmount(payableAmount, depositPercent);
  if (amount <= 0) throw invalid("Đơn đặt phòng này không cần đặt cọc");

  const existedPayment = await prisma.payment.findFirst({
    where: { invoiceId: invoice.id, type: "DEPOSIT", status: "SUCCESS" },
  });
  if (existedPayment) throw invalid("Đã đặt cọc cho đơn đặt phòng này");

  const payment = await prisma.payment.create({
    data: {
      invoiceId: Number(invoiceId),
      type,
      amount,
      method,
      expiredAt: paymentExpiresAt({ type }),
    },
    select: { id: true },
  });
  return { paymentId: payment.id, amount };
}

export async function getCustomerPayment(userId, rawPaymentId) {
  const paymentId = parsePaymentIdOrThrow(rawPaymentId);
  const payment = await prisma.payment.findFirst({
    where: {
      id: paymentId,
      invoice: { booking: { customer: { is: { userId: Number(userId) } } } },
    },
    select: PAYMENT_DETAIL_SELECT,
  });
  if (!payment) throw new AppError("PAYMENT_NOT_FOUND", "Payment not found", 404);
  return presentPayment(payment);
}

export async function createSePayCheckoutLink(rawPaymentId) {
  const paymentId = Number(rawPaymentId);
  if (!Number.isSafeInteger(paymentId) || paymentId <= 0) throw invalid("ID payment không hợp lệ");

  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { invoice: { select: { id: true } } },
  });
  assertSePayTransferCheckoutEligible(payment);
  return buildSePayBankTransferCheckout({
    paymentId: payment.id,
    invoiceId: payment.invoice.id,
    amount: Number(payment.amount),
  });
}

// ---- Staff --------------------------------------------------------------------

/** Staff records a CASH/TRANSFER/CARD payment against an invoice. CARD is confirmed by staff like cash. */
export async function createStaffPayment(body = {}) {
  const { invoiceId, method, amount, type } = body;
  if (!invoiceId) throw invalid("invoiceId là trường bắt buộc");
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
    throw invalid("Số tiền cần thanh toán không hợp lệ");
  }
  if (!["CASH", "TRANSFER", "CARD"].includes(method)) {
    throw invalid("Phương thức thanh toán không hợp lệ (chỉ hỗ trợ CASH, TRANSFER hoặc CARD)");
  }
  if (type && !["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT"].includes(type)) {
    throw invalid("Loại thanh toán không hợp lệ.");
  }

  const invoice = await prisma.invoice.findUnique({
    where: { id: Number(invoiceId) },
    select: { status: true },
  });
  if (!invoice) throw invalid("Không tồn tại Hóa đơn");
  if (invoice.status === "DONE") throw invalid("Hóa đơn đã được thanh toán");
  if (invoice.status === "CANCELLED") throw invalid("Hóa đơn đã được hủy bỏ");

  const existedRoomOrDeposit = await prisma.payment.findFirst({
    where: { invoiceId: Number(invoiceId), type: { in: ["ROOM_PAYMENT", "DEPOSIT"] } },
    select: { id: true },
  });
  const paymentType = type || (existedRoomOrDeposit ? "SERVICE_PAYMENT" : "ROOM_PAYMENT");
  if (paymentType === "SERVICE_PAYMENT" && !existedRoomOrDeposit) {
    throw invalid("Không thể tạo thanh toán SERVICE khi chưa có ROOM hoặc DEPOSIT");
  }

  const payment = await prisma.payment.create({
    data: {
      invoiceId: Number(invoiceId),
      amount: Number(amount),
      method,
      type: paymentType,
      expiredAt: paymentExpiresAt({ type: paymentType }),
    },
    select: { id: true },
  });
  return { paymentId: payment.id };
}

export async function getPayment(rawPaymentId) {
  const paymentId = parsePaymentIdOrThrow(rawPaymentId);
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: PAYMENT_DETAIL_SELECT,
  });
  if (!payment) throw new AppError("PAYMENT_NOT_FOUND", "Payment not found", 404);
  return presentPayment(payment);
}
