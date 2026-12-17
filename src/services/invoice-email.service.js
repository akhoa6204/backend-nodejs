import { prisma } from "../config/prisma.js";
import { sendInvoiceEmail } from "../integrations/mail/invoice-email.js";
import { AppError } from "../utils/app-error.js";
import { getInvoicePrint } from "./invoice-print.service.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Emails the invoice to the guest. `to` overrides the booking email (for
 * example a company address); otherwise the booking email is used.
 */
export async function emailInvoice(invoiceId, body = {}, { client = prisma, userId = null, transport } = {}) {
  const requested = typeof body?.to === "string" ? body.to.trim() : "";
  if (requested && (!EMAIL_PATTERN.test(requested) || requested.length > 191)) {
    throw new AppError("INVALID_EMAIL", "Email không hợp lệ", 400);
  }
  const doc = await getInvoicePrint(invoiceId, { client, cashierId: userId });
  if (doc.invoice.status === "CANCELLED") throw new AppError("INVOICE_CANCELLED", "Hoá đơn đã huỷ", 409);
  const to = requested || doc.guest.email;
  if (!to) throw new AppError("EMAIL_REQUIRED", "Đặt phòng không có email, vui lòng nhập email nhận hoá đơn", 400);
  try {
    await sendInvoiceEmail({ to, doc, ...(transport ? { transport } : {}) });
  } catch (error) {
    throw new AppError("EMAIL_SEND_FAILED", "Không gửi được email, vui lòng thử lại", 502, { cause: error, expose: true });
  }
  return { invoiceId: doc.invoice.id, to, sentAt: new Date() };
}
