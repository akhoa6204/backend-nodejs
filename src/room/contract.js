import { presentRoomType, roomTypeInclude } from "../room-type/contract.js";

export const roomInclude = {
  roomType: { include: roomTypeInclude },
};

export function presentRoom(room) {
  return {
    ...room,
    roomType: room.roomType ? presentRoomType(room.roomType) : null,
  };
}

export function parseAvailabilityDates(query = {}) {
  const startRaw = query.startDate ?? query.checkIn;
  const endRaw = query.endDate ?? query.checkOut;
  if (!startRaw && !endRaw) return { start: null, end: null };
  if (!startRaw || !endRaw) {
    return { error: "startDate and endDate are required together" };
  }
  const start = new Date(startRaw);
  const end = new Date(endRaw);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) {
    return { error: "Check-out date must be after check-in date" };
  }
  return { start, end };
}

export const ROOM_STATUSES = Object.freeze([
  "VACANT_CLEAN",
  "VACANT_DIRTY",
  "OCCUPIED_CLEAN",
  "OCCUPIED_DIRTY",
  "OUT_OF_SERVICE",
]);

export const CURRENT_BLOCKING_BOOKING_STATUSES = Object.freeze([
  "CONFIRMED",
  "OVERDUE",
  "CHECKED_IN",
]);
