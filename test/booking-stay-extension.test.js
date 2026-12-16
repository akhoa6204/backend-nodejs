import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import {
  MAX_EXTENSION_NIGHTS,
  extendStay,
  mapStayExtensionError,
  mapStayExtensionRequest,
  previewStayExtension,
} from "../src/services/booking/extend.service.js";

const day = (value) => new Date(`${value}T00:00:00.000Z`);
const NOW = new Date("2026-12-13T03:00:00.000Z"); // 10:00 in Da Nang

function fakeTx({
  status = "CHECKED_IN",
  checkOut = "2026-12-14",
  conflict = null,
  invoiceStatus = "ACTIVE",
  rooms = [],
  busyRoomIds = [],
  target = null,
} = {}) {
  const calls = [];
  const booking = {
    id: 8,
    bookingCode: "DS2612120",
    status,
    roomId: 204,
    checkIn: day("2026-12-12"),
    checkOut: day(checkOut),
    room: { id: 204, roomTypeId: 3, roomType: { id: 3, basePrice: new Prisma.Decimal("1420000") } },
    invoice: { id: 31, status: invoiceStatus },
  };
  const items = [{ type: "ROOM", quantity: 2, unitPrice: new Prisma.Decimal("1420000"), totalPrice: new Prisma.Decimal("2840000") }];
  const tx = {
    calls,
    $transaction: async (fn) => fn(tx),
    $queryRaw: async (strings, ...values) => {
      calls.push(["lock", strings.join("?").replace(/\s+/g, " ").trim(), values]);
      return [{ id: values[0] }];
    },
    booking: {
      findUnique: async (args) => { calls.push(["booking.findUnique", args]); return booking; },
      findFirst: async (args) => {
        calls.push(["booking.findFirst", args]);
        if (args.where.id?.not !== undefined && args.where.roomId === 204) return conflict;
        // reassignment lookup of the booking itself
        return { id: 8, roomId: booking.roomId, status: booking.status, checkIn: booking.checkIn, checkOut: booking.checkOut };
      },
      findMany: async (args) => {
        calls.push(["booking.findMany", args]);
        return busyRoomIds.map((roomId) => ({ roomId }));
      },
      update: async (args) => {
        calls.push(["booking.update", args]);
        Object.assign(booking, args.data);
        return booking;
      },
    },
    room: {
      findMany: async (args) => { calls.push(["room.findMany", args]); return rooms; },
      findUnique: async (args) => {
        calls.push(["room.findUnique", args]);
        if (args.where.id === 204) return { id: 204, isActive: true, status: "OCCUPIED_CLEAN" };
        return target;
      },
      update: async (args) => { calls.push(["room.update", args]); return args.data; },
    },
    housekeepingTask: {
      findFirst: async () => null,
      create: async (args) => args.data,
    },
    invoiceItem: {
      create: async (args) => {
        calls.push(["invoiceItem.create", args]);
        items.push(args.data);
        return args.data;
      },
    },
    invoice: {
      findUnique: async () => ({ id: 31, discountAmount: new Prisma.Decimal(0), items, payments: [] }),
      update: async (args) => { calls.push(["invoice.update", args]); return args.data; },
    },
  };
  return { tx, calls, booking };
}

const rejectsWith = async (promise, code, status) => {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    if (status) assert.equal(mapStayExtensionError(error).status, status);
    return true;
  });
};

test("request accepts checkOut and optional roomId only", () => {
  assert.deepEqual(mapStayExtensionRequest({ checkOut: "2026-12-15" }), { checkOut: day("2026-12-15"), roomId: null });
  assert.deepEqual(mapStayExtensionRequest({ checkOut: "2026-12-15", roomId: "303" }), { checkOut: day("2026-12-15"), roomId: 303 });
  for (const body of [null, [], {}, { checkOut: "15/12/2026" }, { checkOut: "2026-02-30" }, { checkOut: "2026-12-15", nights: 1 }, { checkOut: "2026-12-15", roomId: 0 }])
    assert.throws(() => mapStayExtensionRequest(body), (error) => mapStayExtensionError(error).status === 400, JSON.stringify(body));
});

test("preview: free room returns price and no alternatives", async () => {
  const { tx } = fakeTx();
  const preview = await previewStayExtension(tx, { bookingId: "8", checkOut: "2026-12-16", now: NOW });
  assert.deepEqual(preview, {
    bookingId: 8,
    roomId: 204,
    currentCheckOutDate: "2026-12-14",
    newCheckOutDate: "2026-12-16",
    extraNights: 2,
    unitPrice: 1420000,
    amount: 2840000,
    currentRoomAvailable: true,
    conflict: null,
    alternatives: [],
  });
});

test("preview: booked room lists same-type rooms that stay free", async () => {
  const { tx, calls } = fakeTx({
    conflict: { id: 9, bookingCode: "DS2612131", fullName: "Ngô Thanh Tâm", checkIn: day("2026-12-14") },
    rooms: [{ id: 303, name: "303", status: "VACANT_CLEAN" }, { id: 104, name: "104", status: "VACANT_CLEAN" }],
    busyRoomIds: [104],
  });
  const preview = await previewStayExtension(tx, { bookingId: 8, checkOut: "2026-12-15", now: NOW });
  assert.equal(preview.currentRoomAvailable, false);
  assert.deepEqual(preview.conflict, { bookingCode: "DS2612131", guestName: "Ngô Thanh Tâm", checkInDate: "2026-12-14" });
  assert.deepEqual(preview.alternatives, [{ id: 303, name: "303", status: "VACANT_CLEAN" }]);
  const roomQuery = calls.find(([name]) => name === "room.findMany")[1];
  assert.equal(roomQuery.where.roomTypeId, 3);
  assert.equal(roomQuery.where.status, "VACANT_CLEAN");
  const busyQuery = calls.find(([name]) => name === "booking.findMany")[1];
  assert.deepEqual(busyQuery.where.checkOut, { gt: day("2026-12-13") }, "availability starts today, not at the old check-out");
});

test("only checked-in bookings with a later, bounded date can be extended", async () => {
  await rejectsWith(previewStayExtension(fakeTx({ status: "CONFIRMED" }).tx, { bookingId: 8, checkOut: "2026-12-15" }), "INVALID_BOOKING_STATUS", 400);
  await rejectsWith(previewStayExtension(fakeTx().tx, { bookingId: 8, checkOut: "2026-12-14" }), "INVALID_EXTENSION_DATE", 400);
  const tooFar = new Date(day("2026-12-14").getTime() + (MAX_EXTENSION_NIGHTS + 1) * 86_400_000).toISOString().slice(0, 10);
  await rejectsWith(previewStayExtension(fakeTx().tx, { bookingId: 8, checkOut: tooFar }), "INVALID_EXTENSION_DATE", 400);
});

test("extend in place moves check-out and bills the extra nights", async () => {
  const { tx, calls, booking } = fakeTx();
  await extendStay(tx, { bookingId: "8", body: { checkOut: "2026-12-15" }, now: NOW });
  assert.deepEqual(booking.checkOut, day("2026-12-15"));
  const item = calls.find(([name]) => name === "invoiceItem.create")[1].data;
  assert.equal(item.invoiceId, 31);
  assert.equal(item.type, "ROOM");
  assert.equal(item.quantity, 1);
  assert.equal(Number(item.totalPrice), 1420000);
  assert.match(item.description, /2026-12-14 to 2026-12-15 \(1 night\)/);
  const invoiceUpdate = calls.find(([name]) => name === "invoice.update")[1];
  assert.equal(Number(invoiceUpdate.data.subtotal), 4260000);
  assert.ok(calls.findIndex(([name, sql]) => name === "lock" && sql.includes("Booking")) < calls.findIndex(([name]) => name === "booking.update"));
});

test("extend in place is refused when the room is booked; nothing is written", async () => {
  const { tx, calls } = fakeTx({ conflict: { id: 9, bookingCode: "DS2612131", fullName: "Tâm", checkIn: day("2026-12-14") } });
  await rejectsWith(extendStay(tx, { bookingId: 8, body: { checkOut: "2026-12-15" }, now: NOW }), "ROOM_UNAVAILABLE_FOR_EXTENSION", 409);
  assert.equal(calls.some(([name]) => name === "booking.update" || name === "invoiceItem.create"), false);
});

test("moving needs a same-type room and surfaces reassignment conflicts", async () => {
  await rejectsWith(
    extendStay(fakeTx({ target: { id: 305, roomTypeId: 5 } }).tx, { bookingId: 8, body: { checkOut: "2026-12-15", roomId: 305 }, now: NOW }),
    "ROOM_TYPE_MISMATCH",
    400,
  );
  const dirtyTarget = { id: 104, roomTypeId: 3, isActive: true, status: "VACANT_DIRTY", roomType: { isActive: true } };
  await rejectsWith(
    extendStay(fakeTx({ target: dirtyTarget }).tx, { bookingId: 8, body: { checkOut: "2026-12-15", roomId: 104 }, now: NOW }),
    "ROOM_NOT_VACANT_CLEAN",
    409,
  );
});

test("closed invoices cannot take extra nights", async () => {
  await rejectsWith(extendStay(fakeTx({ invoiceStatus: "DONE" }).tx, { bookingId: 8, body: { checkOut: "2026-12-15" }, now: NOW }), "INVOICE_TERMINAL", 409);
});

test("unexpected errors map to a generic 500", () => {
  assert.deepEqual(mapStayExtensionError(new Error("db down")), { status: 500, message: "Internal server error" });
});
