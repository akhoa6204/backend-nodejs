import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { getAllSettings } from "./setting.service.js";
import { calculateInvoiceTotals } from "./invoice.service.js";

dayjs.extend(utc);
dayjs.extend(timezone);

const TZ = "Asia/Ho_Chi_Minh";
const num = (value) => Number(value ?? 0);
const dateKey = (value) => dayjs(value).tz(TZ).format("YYYY-MM-DD");

const lineLabel = (item, booking) => {
  if (item.description) return item.description;
  if (item.type === "ROOM") return `Tiền phòng ${booking.room?.roomType?.name ?? ""}`.trim();
  if (item.type === "SERVICE") return item.service?.name ?? "Dịch vụ";
  if (item.type === "FEE") return "Phụ phí";
  return "Thuế";
};

/** Everything needed to print an invoice: hotel header, guest, stay, lines and money. */
export async function getInvoicePrint(invoiceIdValue, { client = prisma, cashierId = null } = {}) {
  const id = Number(invoiceIdValue);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("INVALID_INVOICE_ID", "invoiceId must be a positive integer", 400);
  const invoice = await client.invoice.findUnique({
    where: { id },
    include: {
      items: { include: { service: { select: { name: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      payments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      eInvoice: true,
      booking: { include: { room: { include: { roomType: { select: { name: true } } } } } },
    },
  });
  if (!invoice) throw new AppError("INVOICE_NOT_FOUND", "Invoice not found", 404);
  const [settings, cashier] = await Promise.all([
    getAllSettings(client),
    cashierId ? client.user.findUnique({ where: { id: cashierId }, select: { fullName: true } }) : null,
  ]);
  const { booking } = invoice;
  const nights = Math.max(0, dayjs(dateKey(booking.checkOut)).diff(dayjs(dateKey(booking.checkIn)), "day"));
  const totals = calculateInvoiceTotals({ items: invoice.items, discountAmount: invoice.discountAmount, payments: invoice.payments, taxRates: invoice.taxRates ?? null });
  const succeeded = invoice.payments.filter((payment) => payment.status === "SUCCESS");
  const deposit = succeeded.filter((payment) => payment.type === "DEPOSIT").reduce((sum, payment) => sum + num(payment.amount), 0);
  const tax = num(totals.taxAmount);
  const serviceCharge = num(totals.serviceCharge);
  const payable = num(totals.payableAmount);
  const netPaid = num(totals.netPaid);

  return {
    hotel: settings.hotel,
    invoice: { id: invoice.id, code: invoice.invoiceCode, status: invoice.status, issuedAt: invoice.issuedAt, paidAt: invoice.paidAt, printedAt: new Date() },
    eInvoice: invoice.eInvoice ? { number: invoice.eInvoice.number, series: invoice.eInvoice.series, buyerName: invoice.eInvoice.buyerName, taxCode: invoice.eInvoice.taxCode } : null,
    guest: { name: booking.fullName, phone: booking.phone, email: booking.email ?? null },
    booking: { id: booking.id, code: booking.bookingCode, room: booking.room?.name ?? null, roomType: booking.room?.roomType?.name ?? null, checkIn: dateKey(booking.checkIn), checkOut: dateKey(booking.checkOut), nights },
    lines: invoice.items.map((item) => ({
      id: item.id,
      type: item.type,
      label: lineLabel(item, booking),
      quantity: item.quantity,
      unit: item.type === "ROOM" ? "NIGHT" : "ITEM",
      unitPrice: num(item.unitPrice),
      total: num(item.unitPrice) * item.quantity,
    })),
    money: {
      subtotal: num(totals.subtotal),
      discount: num(totals.discountAmount),
      serviceCharge,
      serviceChargePercent: invoice.taxRates?.serviceChargePercent ?? 0,
      tax,
      vatPercent: invoice.taxRates?.vatPercent ?? 0,
      total: payable,
      deposit,
      paid: netPaid,
      refunded: num(totals.refundedAmount),
      remaining: Math.max(0, payable - netPaid),
    },
    cashier: cashier?.fullName ?? null,
  };
}

/** The invoice of a booking owned by the signed-in customer, in print form. */
export async function getCustomerBookingInvoicePrint(userId, bookingIdValue, { client = prisma } = {}) {
  const bookingId = Number(bookingIdValue);
  if (!Number.isSafeInteger(bookingId) || bookingId <= 0) throw new AppError("INVALID_BOOKING_ID", "Booking id must be a positive integer", 400);
  const invoice = await client.invoice.findFirst({
    where: { bookingId, booking: { status: { not: "NO_SHOW" }, customer: { is: { userId: Number(userId) } } } },
    select: { id: true },
  });
  if (!invoice) throw new AppError("INVOICE_NOT_FOUND", "Không tìm thấy hoá đơn", 404);
  const doc = await getInvoicePrint(invoice.id, { client });
  return { ...doc, cashier: null };
}
