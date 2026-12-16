import { housekeepingHotelClock, selectAvailableHousekeepingStaff } from "../housekeeping.service.js";
import { BLOCKING_BOOKING_STATUSES } from "../../constants/booking.constants.js";
import { bookingReadInclude } from "../../presenters/booking.presenter.js";
import { BookingDomainError, parseBookingId } from "../../validators/booking.validator.js";

function positiveId(value, field) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new BookingDomainError("INVALID_ID", `${field} must be a positive integer`);
  return id;
}

export class BookingReassignmentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BookingReassignmentError";
    this.code = code;
  }
}

export function mapBookingReassignmentRequest(body = {}) {
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "roomId") {
    throw new BookingReassignmentError(
      "INVALID_BOOKING_UPDATE",
      "Only roomId may be updated through this endpoint",
    );
  }
  return { roomId: positiveId(body.roomId, "roomId") };
}

async function lockReassignmentRooms(tx, roomIds) {
  const ids = [...new Set(roomIds)].sort((left, right) => left - right);
  for (const roomId of ids) {
    const rows = await tx.$queryRaw`
      SELECT id FROM Room WHERE id = ${roomId} FOR UPDATE
    `;
    if (!Array.isArray(rows) || rows.length === 0)
      throw new BookingReassignmentError("ROOM_NOT_FOUND", "Room not found");
  }
  return ids;
}

export async function reassignBookingRoomInTransaction(
  tx,
  { bookingId, targetRoomId, now = new Date() },
) {
  const id = parseBookingId(bookingId);
  const nextRoomId = positiveId(targetRoomId, "roomId");
  if (
    !tx?.$queryRaw
    || !tx?.booking?.findFirst
    || !tx?.booking?.update
    || !tx?.room?.findUnique
    || !tx?.room?.update
    || !tx?.housekeepingTask?.findFirst
    || !tx?.housekeepingTask?.create
  ) {
    throw new BookingReassignmentError(
      "INVALID_TRANSACTION_CLIENT",
      "Transaction client cannot reassign Booking Room",
    );
  }

  await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${id} FOR UPDATE`;
  const booking = await tx.booking.findFirst({
    where: { id, status: { not: "NO_SHOW" } },
    select: { id: true, roomId: true, status: true, checkIn: true, checkOut: true },
  });
  if (!booking)
    throw new BookingReassignmentError("BOOKING_NOT_FOUND", "Booking not found");
  if (!["PENDING", "CONFIRMED", "CHECKED_IN"].includes(booking.status))
    throw new BookingReassignmentError("INVALID_BOOKING_STATUS", "Invalid booking status");
  if (booking.roomId === nextRoomId)
    throw new BookingReassignmentError(
      "ROOM_UNCHANGED",
      "Target Room is already assigned to this Booking",
    );

  await lockReassignmentRooms(tx, [booking.roomId, nextRoomId]);
  const [currentRoom, targetRoom] = await Promise.all([
    tx.room.findUnique({
      where: { id: booking.roomId },
      select: { id: true, isActive: true, status: true },
    }),
    tx.room.findUnique({ where: { id: nextRoomId }, include: { roomType: true } }),
  ]);
  if (!currentRoom)
    throw new BookingReassignmentError("ROOM_NOT_FOUND", "Current Room not found");
  if (!targetRoom)
    throw new BookingReassignmentError("ROOM_NOT_FOUND", "Target Room not found");
  if (!targetRoom.isActive)
    throw new BookingReassignmentError("ROOM_INACTIVE", "Target Room is inactive");
  if (!targetRoom.roomType)
    throw new BookingReassignmentError("ROOM_TYPE_NOT_FOUND", "Room type not found");
  if (!targetRoom.roomType.isActive)
    throw new BookingReassignmentError("ROOM_TYPE_INACTIVE", "Target Room type is inactive");
  if (targetRoom.status !== "VACANT_CLEAN")
    throw new BookingReassignmentError(
      "ROOM_NOT_VACANT_CLEAN",
      "Target Room is not vacant and clean",
    );
  if (booking.status === "CHECKED_IN" && !currentRoom.isActive)
    throw new BookingReassignmentError("ROOM_INACTIVE", "Current Room is inactive");

  const { workDate: hotelToday } = housekeepingHotelClock(now);
  const availabilityCheckIn = booking.checkIn > hotelToday ? booking.checkIn : hotelToday;
  const overlap = await tx.booking.findFirst({
    where: {
      id: { not: id },
      roomId: nextRoomId,
      status: { in: [...BLOCKING_BOOKING_STATUSES] },
      checkIn: { lt: booking.checkOut },
      checkOut: { gt: availabilityCheckIn },
    },
    select: { id: true },
  });
  if (overlap)
    throw new BookingReassignmentError(
      "BOOKING_ALREADY_EXISTS",
      "Target Room is unavailable for the Booking dates",
    );
  const authoritativeOverlap = await tx.$queryRaw`
    SELECT id
    FROM Booking
    WHERE id <> ${id}
      AND room_id = ${nextRoomId}
      AND status IN ('PENDING', 'CONFIRMED', 'OVERDUE', 'CHECKED_IN')
      AND check_in < ${booking.checkOut}
      AND check_out > ${availabilityCheckIn}
    ORDER BY id ASC
    LIMIT 1
    FOR UPDATE
  `;
  if (authoritativeOverlap.length > 0)
    throw new BookingReassignmentError(
      "BOOKING_ALREADY_EXISTS",
      "Target Room is unavailable for the Booking dates",
    );

  if (booking.status === "CHECKED_IN") {
    const duplicateCleaning = await tx.housekeepingTask.findFirst({
      where: {
        bookingId: id,
        roomId: booking.roomId,
        type: "CLEANING",
        status: { in: ["PENDING", "IN_PROGRESS"] },
      },
      select: { id: true },
    });
    if (duplicateCleaning)
      throw new BookingReassignmentError(
        "HOUSEKEEPING_TASK_ALREADY_EXISTS",
        "Housekeeping task already exists",
      );
    const { staffId, workDate } = await selectAvailableHousekeepingStaff(tx, now, {
      lockCandidates: true,
    });
    await tx.room.update({
      where: { id: booking.roomId },
      data: { status: "VACANT_DIRTY" },
    });
    await tx.housekeepingTask.create({
      data: {
        bookingId: id,
        roomId: booking.roomId,
        type: "CLEANING",
        status: "PENDING",
        workDate,
        ...(staffId == null ? {} : { staffId }),
      },
    });
    await tx.room.update({
      where: { id: nextRoomId },
      data: { status: "OCCUPIED_CLEAN" },
    });
  }

  return tx.booking.update({
    where: { id },
    data: { roomId: nextRoomId },
    include: bookingReadInclude,
  });
}

export function reassignBookingRoom(client, { bookingId, body, now = new Date() }) {
  if (!client?.$transaction)
    throw new BookingReassignmentError(
      "INVALID_PRISMA_CLIENT",
      "Prisma client cannot open a Booking Room reassignment transaction",
    );
  const { roomId } = mapBookingReassignmentRequest(body);
  return client.$transaction((tx) => reassignBookingRoomInTransaction(tx, {
    bookingId,
    targetRoomId: roomId,
    now,
  }));
}

export function mapBookingReassignmentError(error) {
  const statuses = {
    INVALID_ID: 400,
    INVALID_BOOKING_UPDATE: 400,
    BOOKING_NOT_FOUND: 404,
    INVALID_BOOKING_STATUS: 400,
    ROOM_UNCHANGED: 400,
    ROOM_NOT_FOUND: 404,
    ROOM_TYPE_NOT_FOUND: 404,
    ROOM_INACTIVE: 400,
    ROOM_TYPE_INACTIVE: 400,
    ROOM_NOT_VACANT_CLEAN: 409,
    BOOKING_ALREADY_EXISTS: 409,
    HOUSEKEEPING_TASK_ALREADY_EXISTS: 400,
  };
  return {
    status: statuses[error?.code] || 500,
    message: statuses[error?.code] ? error.message : "Internal server error",
  };
}
