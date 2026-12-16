import { BLOCKING_BOOKING_STATUSES } from "../../constants/booking.constants.js";
import { BookingDomainError } from "../../validators/booking.validator.js";

/** Widest window one calendar request may cover. */
export const MAX_CALENDAR_DAYS = 62;
const DAY_MS = 86_400_000;

const dateOnly = (value) => value.toISOString().slice(0, 10);

function parseDate(value, field) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BookingDomainError("INVALID_CALENDAR_RANGE", `${field} must be a calendar date (YYYY-MM-DD)`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || dateOnly(date) !== value)
    throw new BookingDomainError("INVALID_CALENDAR_RANGE", `${field} must be a valid calendar date`);
  return date;
}

/** `from` inclusive, `to` exclusive (the morning after the last night shown). */
export function parseCalendarQuery(query = {}) {
  const from = parseDate(query.from, "from");
  const to = parseDate(query.to, "to");
  const days = Math.round((to - from) / DAY_MS);
  if (days <= 0) throw new BookingDomainError("INVALID_CALENDAR_RANGE", "to must be after from");
  if (days > MAX_CALENDAR_DAYS)
    throw new BookingDomainError("INVALID_CALENDAR_RANGE", `A calendar can show at most ${MAX_CALENDAR_DAYS} days`);
  let roomTypeId = null;
  if (query.roomTypeId != null && query.roomTypeId !== "") {
    roomTypeId = Number(query.roomTypeId);
    if (!Number.isSafeInteger(roomTypeId) || roomTypeId <= 0)
      throw new BookingDomainError("INVALID_ID", "roomTypeId must be a positive integer");
  }
  return { from, to, days, roomTypeId };
}

/** Rooms that can be sold on `day`: active, in service and with no blocking stay that night. */
export function countFreeRooms(rooms, bookings, day) {
  const occupied = new Set(
    bookings
      .filter((booking) => BLOCKING_BOOKING_STATUSES.includes(booking.status) && booking.checkIn <= day && booking.checkOut > day)
      .map((booking) => booking.roomId),
  );
  return rooms.filter((room) => room.status !== "OUT_OF_SERVICE" && !occupied.has(room.id)).length;
}

/**
 * Room-by-day view for the front desk: every active room, every stay that
 * touches the window (cancelled included so the legend can show them), and
 * how many rooms are still free each night.
 */
export async function getRoomCalendar(client, query) {
  const { from, to, days, roomTypeId } = parseCalendarQuery(query);
  const rooms = await client.room.findMany({
    where: { isActive: true, ...(roomTypeId ? { roomTypeId } : {}) },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, name: true, status: true, roomType: { select: { id: true, name: true } } },
  });
  const bookings = rooms.length
    ? await client.booking.findMany({
      where: {
        roomId: { in: rooms.map((room) => room.id) },
        status: { not: "NO_SHOW" },
        checkIn: { lt: to },
        checkOut: { gt: from },
      },
      orderBy: [{ roomId: "asc" }, { checkIn: "asc" }],
      select: { id: true, bookingCode: true, roomId: true, fullName: true, checkIn: true, checkOut: true, status: true },
    })
    : [];
  const freeByDay = Array.from({ length: days }, (_, index) => {
    const day = new Date(from.getTime() + index * DAY_MS);
    return { date: dateOnly(day), free: countFreeRooms(rooms, bookings, day) };
  });
  return {
    from: dateOnly(from),
    to: dateOnly(to),
    rooms,
    bookings: bookings.map((booking) => ({
      id: booking.id,
      bookingCode: booking.bookingCode,
      roomId: booking.roomId,
      guestName: booking.fullName,
      checkInDate: dateOnly(booking.checkIn),
      checkOutDate: dateOnly(booking.checkOut),
      status: booking.status,
    })),
    freeByDay,
  };
}

export function mapRoomCalendarError(error) {
  const status = error instanceof BookingDomainError ? error.status : undefined;
  return { status: status || 500, message: status ? error.message : "Internal server error" };
}
