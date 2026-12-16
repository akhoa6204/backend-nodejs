import { Prisma } from "@prisma/client";
import { quoteStay } from "../pricing.service.js";
import { BLOCKING_BOOKING_STATUSES } from "../../constants/booking.constants.js";
import { bookingReadInclude } from "../../presenters/booking.presenter.js";
import { BookingDomainError, parseBookingId } from "../../validators/booking.validator.js";
import { housekeepingHotelClock } from "../housekeeping.service.js";
import { calculateStayNights, createRoomInvoiceItem, recalculateInvoice, toMoney } from "../invoice.service.js";
import {
  BookingReassignmentError,
  mapBookingReassignmentError,
  reassignBookingRoomInTransaction,
} from "./reassign.service.js";

/** Longest extension accepted in one step; longer stays should be a new booking. */
export const MAX_EXTENSION_NIGHTS = 30;

const REQUEST_KEYS = new Set(["checkOut", "roomId"]);

const dateOnly = (value) => value.toISOString().slice(0, 10);

function parseCalendarDate(value, field) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BookingDomainError("INVALID_EXTENSION_DATE", `${field} must be a calendar date (YYYY-MM-DD)`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || dateOnly(date) !== value)
    throw new BookingDomainError("INVALID_EXTENSION_DATE", `${field} must be a valid calendar date`);
  return date;
}

function positiveId(value, field) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new BookingDomainError("INVALID_ID", `${field} must be a positive integer`);
  return id;
}

/** Body of PATCH /staff/bookings/:id/extend: { checkOut, roomId? }. */
export function mapStayExtensionRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new BookingDomainError("INVALID_EXTENSION_REQUEST", "Request body must be an object");
  const unknown = Object.keys(body).filter((key) => !REQUEST_KEYS.has(key));
  if (unknown.length)
    throw new BookingDomainError("INVALID_EXTENSION_REQUEST", `Unknown field: ${unknown.join(", ")}`);
  return {
    checkOut: parseCalendarDate(body.checkOut, "checkOut"),
    roomId: body.roomId == null || body.roomId === "" ? null : positiveId(body.roomId, "roomId"),
  };
}

/** Throws unless the booking is in-house and the new date is a later, bounded check-out. */
export function assertExtendable(booking, newCheckOut) {
  if (!booking) throw new BookingDomainError("BOOKING_NOT_FOUND", "Booking not found", 404);
  if (booking.status !== "CHECKED_IN")
    throw new BookingDomainError("INVALID_BOOKING_STATUS", "Only checked-in bookings can be extended");
  if (newCheckOut <= booking.checkOut)
    throw new BookingDomainError("INVALID_EXTENSION_DATE", "checkOut must be after the current check-out date");
  const extraNights = calculateStayNights(booking.checkOut, newCheckOut);
  if (extraNights > MAX_EXTENSION_NIGHTS)
    throw new BookingDomainError(
      "INVALID_EXTENSION_DATE",
      `A stay can be extended by at most ${MAX_EXTENSION_NIGHTS} nights at a time`,
    );
  return extraNights;
}

function findBlockingBooking(client, { bookingId, roomId, from, to }) {
  return client.booking.findFirst({
    where: {
      id: { not: bookingId },
      roomId,
      status: { in: [...BLOCKING_BOOKING_STATUSES] },
      checkIn: { lt: to },
      checkOut: { gt: from },
    },
    orderBy: { checkIn: "asc" },
    select: { id: true, bookingCode: true, fullName: true, checkIn: true },
  });
}

/** Same-type rooms the guest could move to now and keep until the new check-out. */
async function findAlternativeRooms(client, { booking, newCheckOut, now }) {
  const { workDate: hotelToday } = housekeepingHotelClock(now);
  const from = booking.checkIn > hotelToday ? booking.checkIn : hotelToday;
  const candidates = await client.room.findMany({
    where: {
      id: { not: booking.roomId },
      roomTypeId: booking.room.roomTypeId,
      isActive: true,
      status: "VACANT_CLEAN",
    },
    orderBy: { id: "asc" },
    select: { id: true, name: true, status: true },
  });
  if (!candidates.length) return [];
  const busy = await client.booking.findMany({
    where: {
      roomId: { in: candidates.map((room) => room.id) },
      status: { in: [...BLOCKING_BOOKING_STATUSES] },
      checkIn: { lt: newCheckOut },
      checkOut: { gt: from },
    },
    select: { roomId: true },
  });
  const busyIds = new Set(busy.map((row) => row.roomId));
  return candidates.filter((room) => !busyIds.has(room.id));
}

const presentConflict = (conflict) => conflict && ({
  bookingCode: conflict.bookingCode,
  guestName: conflict.fullName,
  checkInDate: dateOnly(conflict.checkIn),
});

/**
 * What extending to `checkOut` would cost and whether the current room is free.
 * When it is not, lists same-type rooms the guest can move to.
 */
export async function previewStayExtension(client, { bookingId, checkOut, now = new Date() }) {
  const id = parseBookingId(bookingId);
  const newCheckOut = parseCalendarDate(checkOut, "checkOut");
  const booking = await client.booking.findUnique({
    where: { id },
    include: { room: { include: { roomType: true } } },
  });
  const extraNights = assertExtendable(booking, newCheckOut);
  const conflict = await findBlockingBooking(client, {
    bookingId: id, roomId: booking.roomId, from: booking.checkOut, to: newCheckOut,
  });
  const alternatives = conflict ? await findAlternativeRooms(client, { booking, newCheckOut, now }) : [];
  const quote = await quoteStay(client, {
    roomType: booking.room.roomType, checkIn: booking.checkOut, checkOut: newCheckOut, channel: "FRONT_DESK", bookedAt: now, withStayRules: false,
  });
  const unitPrice = toMoney(quote.unitPrice, "pricing.unitPrice");
  return {
    bookingId: id,
    roomId: booking.roomId,
    currentCheckOutDate: dateOnly(booking.checkOut),
    newCheckOutDate: dateOnly(newCheckOut),
    extraNights,
    unitPrice: Number(unitPrice),
    amount: Number(unitPrice.times(extraNights).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)),
    currentRoomAvailable: !conflict,
    conflict: presentConflict(conflict),
    alternatives,
  };
}

function rethrowReassignment(error) {
  if (!(error instanceof BookingReassignmentError)) throw error;
  const { status, message } = mapBookingReassignmentError(error);
  throw new BookingDomainError(error.code, message, status, error);
}

/**
 * Extend an in-house stay: move check-out, optionally move to another room of
 * the same type, and add the extra nights to the invoice as a ROOM item.
 */
export async function extendStayInTransaction(tx, { bookingId, checkOut, roomId = null, now = new Date() }) {
  const id = parseBookingId(bookingId);
  await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${id} FOR UPDATE`;
  const booking = await tx.booking.findUnique({
    where: { id },
    include: { room: { include: { roomType: true } }, invoice: { select: { id: true, status: true } } },
  });
  const extraNights = assertExtendable(booking, checkOut);
  const previousCheckOut = booking.checkOut;
  if (!booking.invoice) throw new BookingDomainError("INVOICE_NOT_FOUND", "Invoice not found", 404);
  if (["DONE", "CANCELLED"].includes(booking.invoice.status))
    throw new BookingDomainError("INVOICE_TERMINAL", "The invoice is already closed", 409);

  const moving = roomId != null && roomId !== booking.roomId;
  if (moving) {
    const target = await tx.room.findUnique({ where: { id: roomId }, select: { id: true, roomTypeId: true } });
    if (!target) throw new BookingDomainError("ROOM_NOT_FOUND", "Target Room not found", 404);
    if (target.roomTypeId !== booking.room.roomTypeId)
      throw new BookingDomainError("ROOM_TYPE_MISMATCH", "The new room must be the same room type");
    await tx.booking.update({ where: { id }, data: { checkOut } });
    await reassignBookingRoomInTransaction(tx, { bookingId: id, targetRoomId: roomId, now })
      .catch(rethrowReassignment);
  } else {
    await tx.$queryRaw`SELECT id FROM Room WHERE id = ${booking.roomId} FOR UPDATE`;
    const conflict = await findBlockingBooking(tx, {
      bookingId: id, roomId: booking.roomId, from: previousCheckOut, to: checkOut,
    });
    if (conflict)
      throw new BookingDomainError(
        "ROOM_UNAVAILABLE_FOR_EXTENSION",
        `Room is booked from ${dateOnly(conflict.checkIn)} (${conflict.bookingCode}); choose another room`,
        409,
      );
    await tx.booking.update({ where: { id }, data: { checkOut } });
  }

  // Extra nights follow the rate sheet (hand-set prices, weekend/season rules).
  const quote = await quoteStay(tx, {
    roomType: booking.room.roomType, checkIn: previousCheckOut, checkOut, channel: "FRONT_DESK", withStayRules: false,
  });
  await createRoomInvoiceItem(tx, {
    invoiceId: booking.invoice.id,
    nights: extraNights,
    unitPrice: quote.unitPrice,
    description: `Stay extension ${dateOnly(previousCheckOut)} to ${dateOnly(checkOut)} (${extraNights} night${extraNights === 1 ? "" : "s"})`,
  });
  await recalculateInvoice(tx, booking.invoice.id);
  return tx.booking.findUnique({ where: { id }, include: bookingReadInclude });
}

export function extendStay(client, { bookingId, body, now = new Date() }) {
  const { checkOut, roomId } = mapStayExtensionRequest(body);
  return client.$transaction((tx) => extendStayInTransaction(tx, { bookingId, checkOut, roomId, now }));
}

export function mapStayExtensionError(error) {
  const status = error instanceof BookingDomainError ? error.status : undefined;
  return {
    status: status || 500,
    message: status ? error.message : "Internal server error",
  };
}
