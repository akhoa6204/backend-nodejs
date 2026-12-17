import { Prisma } from "@prisma/client";
import { bookingReadInclude } from "../../presenters/booking.presenter.js";
import { parseBookingId } from "../../validators/booking.validator.js";
import { reserveLateCancellationRefundInTransaction } from "./cancel.service.js";
import { loadBookingPolicy } from "./policy.service.js";

export class BookingNoShowResolutionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BookingNoShowResolutionError";
    this.code = code;
  }
}

export async function resolveOverdueBookingNoShowInTransaction(tx, bookingId, { actorId = null, now = new Date() } = {}) {
  const id = parseBookingId(bookingId);
  if (!tx?.$queryRaw || !tx?.booking?.findUnique || !tx?.booking?.updateMany) {
    throw new BookingNoShowResolutionError(
      "INVALID_TRANSACTION_CLIENT",
      "Transaction client cannot resolve overdue Booking",
    );
  }
  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM \`Booking\` WHERE id = ${id} FOR UPDATE
  `);
  const booking = await tx.booking.findUnique({
    where: { id },
    select: { id: true, status: true, checkIn: true, checkOut: true },
  });
  if (!booking)
    throw new BookingNoShowResolutionError("BOOKING_NOT_FOUND", "Booking not found");
  if (booking.status !== "OVERDUE")
    throw new BookingNoShowResolutionError("INVALID_BOOKING_STATUS", "Invalid booking status");
  const updated = await tx.booking.updateMany({
    where: { id, status: "OVERDUE" },
    data: { status: "NO_SHOW" },
  });
  if (updated.count !== 1)
    throw new BookingNoShowResolutionError("BOOKING_STATE_CHANGED", "Booking state changed");
  // No-show follows the late-cancellation rule: keep at most N nights, refund the rest.
  if (tx.invoice?.findUnique && tx.payment?.findMany) {
    const invoice = await tx.invoice.findUnique({ where: { bookingId: id }, select: { id: true } });
    if (invoice) {
      const policy = await loadBookingPolicy(tx);
      await reserveLateCancellationRefundInTransaction(tx, {
        invoiceId: invoice.id, createdByUserId: actorId, reason: "Khách không đến", now, policy, booking,
      });
    }
  }
  return tx.booking.findUnique({ where: { id }, include: bookingReadInclude });
}

export function resolveOverdueBookingNoShow(client, bookingId, options = {}) {
  if (!client?.$transaction)
    throw new BookingNoShowResolutionError(
      "INVALID_PRISMA_CLIENT",
      "Prisma client cannot open an overdue Booking transaction",
    );
  return client.$transaction((tx) => resolveOverdueBookingNoShowInTransaction(tx, bookingId, options));
}

export function mapBookingNoShowResolutionError(error) {
  const statuses = {
    INVALID_ID: 400,
    BOOKING_NOT_FOUND: 404,
    INVALID_BOOKING_STATUS: 400,
    BOOKING_STATE_CHANGED: 409,
  };
  return {
    status: statuses[error?.code] || 500,
    message: statuses[error?.code] ? error.message : "Internal server error",
  };
}
