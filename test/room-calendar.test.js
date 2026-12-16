import assert from "node:assert/strict";
import test from "node:test";
import { countFreeRooms, getRoomCalendar, mapRoomCalendarError, parseCalendarQuery } from "../src/services/booking/calendar.service.js";

const day = (value) => new Date(`${value}T00:00:00.000Z`);

const rooms = [
  { id: 1, name: "101", status: "OCCUPIED_CLEAN", roomType: { id: 1, name: "Standard" } },
  { id: 2, name: "102", status: "VACANT_CLEAN", roomType: { id: 2, name: "Deluxe" } },
  { id: 3, name: "103", status: "OUT_OF_SERVICE", roomType: { id: 2, name: "Deluxe" } },
];
const bookings = [
  { id: 10, bookingCode: "A", roomId: 1, fullName: "Mai", checkIn: day("2026-12-12"), checkOut: day("2026-12-14"), status: "CHECKED_IN" },
  { id: 11, bookingCode: "B", roomId: 2, fullName: "Hùng", checkIn: day("2026-12-13"), checkOut: day("2026-12-15"), status: "CANCELLED" },
];

const client = (calls = []) => ({
  room: { findMany: async (args) => { calls.push(["rooms", args]); return rooms; } },
  booking: { findMany: async (args) => { calls.push(["bookings", args]); return bookings; } },
});

test("query needs a forward range of at most 62 days", () => {
  assert.deepEqual(parseCalendarQuery({ from: "2026-12-07", to: "2026-12-21" }), { from: day("2026-12-07"), to: day("2026-12-21"), days: 14, roomTypeId: null });
  assert.equal(parseCalendarQuery({ from: "2026-12-07", to: "2026-12-08", roomTypeId: "2" }).roomTypeId, 2);
  for (const query of [{}, { from: "2026-12-07" }, { from: "2026-12-07", to: "2026-12-07" }, { from: "2026-12-07", to: "2027-03-01" }, { from: "2026-12-07", to: "2026-12-08", roomTypeId: "x" }])
    assert.equal(mapRoomCalendarError(catchError(() => parseCalendarQuery(query))).status, 400, JSON.stringify(query));
});

function catchError(fn) {
  try { fn(); } catch (error) { return error; }
  return null;
}

test("free rooms skip out-of-service rooms and nights with a live stay; cancelled stays do not block", () => {
  assert.equal(countFreeRooms(rooms, bookings, day("2026-12-11")), 2);
  assert.equal(countFreeRooms(rooms, bookings, day("2026-12-13")), 1);
  assert.equal(countFreeRooms(rooms, bookings, day("2026-12-14")), 2, "check-out day is free");
});

test("calendar returns rooms, overlapping stays and free count per day", async () => {
  const calls = [];
  const data = await getRoomCalendar(client(calls), { from: "2026-12-12", to: "2026-12-15" });
  assert.equal(data.from, "2026-12-12");
  assert.equal(data.to, "2026-12-15");
  assert.equal(data.rooms.length, 3);
  assert.deepEqual(data.bookings[0], { id: 10, bookingCode: "A", roomId: 1, guestName: "Mai", checkInDate: "2026-12-12", checkOutDate: "2026-12-14", status: "CHECKED_IN" });
  assert.deepEqual(data.freeByDay, [{ date: "2026-12-12", free: 1 }, { date: "2026-12-13", free: 1 }, { date: "2026-12-14", free: 2 }]);
  const where = calls.find(([name]) => name === "bookings")[1].where;
  assert.deepEqual(where.status, { not: "NO_SHOW" });
  assert.deepEqual(where.checkIn, { lt: day("2026-12-15") });
  assert.deepEqual(where.checkOut, { gt: day("2026-12-12") });
});

test("room type filter narrows the rooms query", async () => {
  const calls = [];
  await getRoomCalendar(client(calls), { from: "2026-12-12", to: "2026-12-13", roomTypeId: "2" });
  assert.deepEqual(calls[0][1].where, { isActive: true, roomTypeId: 2 });
});
