import { getSettingGroup } from "../setting.service.js";
import { calculateCheckInFinancials } from "./stay.service.js";
import { calculateLateCancellationRetention } from "./policy.service.js";
import { calculateStayNights, getSuccessfulPaidAmountByTypes, toMoney } from "../invoice.service.js";
import { reserveCancellationRefundsInTransaction } from "../payment/refund.service.js";
import { bookingReadInclude } from "../../presenters/booking.presenter.js";
import { BookingDomainError, parseBookingId } from "../../validators/booking.validator.js";

export const HOTEL_TIME_ZONE = "Asia/Ho_Chi_Minh";
export const HOTEL_CHECK_IN_TIME = "14:00";

export class BookingCancellationError extends Error {
  constructor(code, message) { super(message); this.name = "BookingCancellationError"; this.code = code; }
}

function positiveId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new BookingDomainError("INVALID_ID", "authenticated user id must be a positive integer");
  return id;
}
export function mapBookingCancellationRequest(body = {}) {
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason) throw new BookingDomainError("REQUIRED_FIELD", "reason is required");
  return { reason };
}
const DEFAULT_POLICY = Object.freeze({ checkInTime: HOTEL_CHECK_IN_TIME, freeCancellationHours: 24 });
const HOUR_MS = 3600000;

export function authoritativeCheckInInstant(checkIn, checkInTime = HOTEL_CHECK_IN_TIME) {
  const day = new Date(checkIn).toISOString().slice(0, 10);
  const time = /^\d{2}:\d{2}$/.test(checkInTime ?? "") ? checkInTime : HOTEL_CHECK_IN_TIME;
  return new Date(`${day}T${time}:00+07:00`);
}
/**
 * Full automatic refund when the booking is cancelled at least
 * `freeCancellationHours` before check-in time (both from the booking policy settings).
 */
export function isAutomaticRefundEligible(checkIn, cancelledAt, policy = DEFAULT_POLICY) {
  const hours = Number.isFinite(Number(policy?.freeCancellationHours)) ? Number(policy.freeCancellationHours) : DEFAULT_POLICY.freeCancellationHours;
  return cancelledAt.getTime() <= authoritativeCheckInInstant(checkIn, policy?.checkInTime).getTime() - hours * HOUR_MS;
}

export async function cancelBookingInTransaction(tx, { bookingId, actorId, reason, staffCancel = false, now = new Date() }) {
  const id = parseBookingId(bookingId); const userId = positiveId(actorId);
  await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${id} FOR UPDATE`;
  const booking = await tx.booking.findFirst({ where: { id, status: { not: "NO_SHOW" }, ...(staffCancel ? {} : { customer: { is: { userId } } }) }, select: { id: true, status: true, checkIn: true, checkOut: true } });
  if (!booking) throw new BookingCancellationError("BOOKING_NOT_FOUND", "Booking not found");
  if (booking.status === "CANCELLED") throw new BookingCancellationError("BOOKING_ALREADY_CANCELLED", "Booking is already cancelled");
  if (!["PENDING", "CONFIRMED", ...(staffCancel ? ["OVERDUE"] : [])].includes(booking.status)) throw new BookingCancellationError("INVALID_BOOKING_STATUS", "Invalid booking status");
  if (await tx.cancelReason.findUnique({ where: { bookingId: id }, select: { id: true } })) throw new BookingCancellationError("CANCEL_REASON_ALREADY_EXISTS", "Cancel reason already exists");
  const rows = await tx.$queryRaw`SELECT id FROM Invoice WHERE booking_id = ${id} FOR UPDATE`;
  const invoiceId = Number(rows?.[0]?.id);
  if (!invoiceId) throw new BookingCancellationError("INVOICE_NOT_FOUND", "Invoice not found");
  if (!await tx.user.findUnique({ where: { id: userId }, select: { id: true } })) throw new BookingCancellationError("UNAUTHENTICATED", "Unauthenticated");
  await tx.invoice.update({ where: { id: invoiceId }, data: { status: "CANCELLED" } });
  await tx.cancelReason.create({ data: { bookingId: id, userId, content: reason, staffCancel: Boolean(staffCancel) } });
  const policy = await getSettingGroup("bookingPolicy", tx);
  const refundable = isAutomaticRefundEligible(booking.checkIn, now, policy);
  const result = await tx.booking.update({ where: { id }, data: { status: "CANCELLED", refundable }, include: bookingReadInclude });
  if (refundable) await reserveCancellationRefundsInTransaction(tx, { invoiceId, createdByUserId: userId, reason, now });
  else await reserveLateCancellationRefundInTransaction(tx, { invoiceId, createdByUserId: userId, reason, now, policy, booking });
  return result;
}

/**
 * Late cancellation (inside the free-cancellation window) or no-show: the hotel keeps
 * at most `lateCancellationMaxNights` nights of what was paid and refunds the rest.
 */
export async function calculateLateCancellationRefund(tx, { invoiceId, policy, booking }) {
  if (!tx?.invoice?.findUnique) return null;
  const invoice = await tx.invoice.findUnique({ where: { id: invoiceId }, include: { items: true, payments: true } });
  if (!invoice) return null;
  const nights = Math.max(1, calculateStayNights(booking.checkIn, booking.checkOut));
  const { requiredRoomAmount } = calculateCheckInFinancials(invoice);
  const nightlyTotal = toMoney(requiredRoomAmount).dividedBy(nights);
  const paid = getSuccessfulPaidAmountByTypes(invoice.payments || [], ["DEPOSIT", "ROOM_PAYMENT"]);
  const refunded = (invoice.payments || [])
    .filter((payment) => payment.type === "REFUND" && ["PENDING", "SUCCESS"].includes(payment.status))
    .reduce((total, payment) => total.plus(toMoney(payment.amount)), toMoney(0));
  const net = paid.minus(refunded);
  return calculateLateCancellationRetention({ paidAmount: net.isNegative() ? 0 : net, nightlyTotal, policy });
}

export async function reserveLateCancellationRefundInTransaction(tx, { invoiceId, createdByUserId, reason, now, policy, booking }) {
  if (!booking?.checkIn || !booking?.checkOut) return [];
  const retention = await calculateLateCancellationRefund(tx, { invoiceId, policy, booking });
  if (!retention || retention.refund.lessThanOrEqualTo(0)) return [];
  return reserveCancellationRefundsInTransaction(tx, {
    invoiceId, createdByUserId, now, maxAmount: retention.refund,
    reason: `${reason} (giữ ${retention.maxNights} đêm theo chính sách huỷ muộn)`,
  });
}

export function cancelBooking(client, { bookingId, actorId, body, staffCancel = false, now = new Date() }) {
  const { reason } = mapBookingCancellationRequest(body);
  return client.$transaction((tx) => cancelBookingInTransaction(tx, { bookingId, actorId, reason, staffCancel, now }));
}
export function mapBookingCancellationError(error) {
  const statuses = { INVALID_ID:400, REQUIRED_FIELD:400, UNAUTHENTICATED:401, BOOKING_NOT_FOUND:404, INVOICE_NOT_FOUND:404, INVALID_BOOKING_STATUS:400, BOOKING_ALREADY_CANCELLED:400, CANCEL_REASON_ALREADY_EXISTS:400 };
  return { status: statuses[error?.code] || 500, message: statuses[error?.code] ? error.message : "Internal server error" };
}
