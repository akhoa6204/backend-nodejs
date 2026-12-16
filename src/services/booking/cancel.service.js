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
export function authoritativeCheckInInstant(checkIn) {
  const day = new Date(checkIn).toISOString().slice(0, 10);
  return new Date(`${day}T14:00:00+07:00`);
}
export function isAutomaticRefundEligible(checkIn, cancelledAt) {
  return cancelledAt.getTime() <= authoritativeCheckInInstant(checkIn).getTime() - 86400000;
}

export async function cancelBookingInTransaction(tx, { bookingId, actorId, reason, staffCancel = false, now = new Date() }) {
  const id = parseBookingId(bookingId); const userId = positiveId(actorId);
  await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${id} FOR UPDATE`;
  const booking = await tx.booking.findFirst({ where: { id, status: { not: "NO_SHOW" }, ...(staffCancel ? {} : { customer: { is: { userId } } }) }, select: { id: true, status: true, checkIn: true } });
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
  const result = await tx.booking.update({ where: { id }, data: { status: "CANCELLED", refundable: isAutomaticRefundEligible(booking.checkIn, now) }, include: bookingReadInclude });
  if (isAutomaticRefundEligible(booking.checkIn, now)) await reserveCancellationRefundsInTransaction(tx, { invoiceId, createdByUserId: userId, reason, now });
  return result;
}

export function cancelBooking(client, { bookingId, actorId, body, staffCancel = false, now = new Date() }) {
  const { reason } = mapBookingCancellationRequest(body);
  return client.$transaction((tx) => cancelBookingInTransaction(tx, { bookingId, actorId, reason, staffCancel, now }));
}
export function mapBookingCancellationError(error) {
  const statuses = { INVALID_ID:400, REQUIRED_FIELD:400, UNAUTHENTICATED:401, BOOKING_NOT_FOUND:404, INVOICE_NOT_FOUND:404, INVALID_BOOKING_STATUS:400, BOOKING_ALREADY_CANCELLED:400, CANCEL_REASON_ALREADY_EXISTS:400 };
  return { status: statuses[error?.code] || 500, message: statuses[error?.code] ? error.message : "Internal server error" };
}
