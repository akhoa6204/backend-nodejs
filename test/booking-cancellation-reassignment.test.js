import assert from "node:assert/strict";
import test from "node:test";
import { adminBookingsRouter, bookingsRouter } from "../src/routes/booking.routes.js";
import {
  cancelBooking,
  cancelBookingInTransaction,
  mapBookingCancellationError,
  mapBookingCancellationRequest,
} from "../src/services/booking/cancel.service.js";
import {
  mapBookingReassignmentError,
  mapBookingReassignmentRequest,
  reassignBookingRoom,
  reassignBookingRoomInTransaction,
} from "../src/services/booking/reassign.service.js";

function cancellationTx({
  status = "PENDING",
  owned = true,
  invoice = true,
  existingReason = null,
  actor = true,
  failReason = false,
} = {}) {
  const calls = [];
  const tx = {
    $queryRaw: async (strings, value) => {
      const sql = strings.join("?").replace(/\s+/g, " ").trim();
      calls.push(["lock", sql, value]);
      if (sql.includes("Invoice")) return invoice ? [{ id: 12 }] : [];
      return [{ id: value }];
    },
    booking: {
      findFirst: async (args) => {
        calls.push(["booking.findFirst", args]);
        if (status === "NO_SHOW" || (!owned && args.where.customer)) return null;
        return { id: 8, roomId: 4, status, checkIn: new Date("2026-09-10T00:00:00.000Z") };
      },
      update: async (args) => {
        calls.push(["booking.update", args]);
        return {
          id: 8,
          status: args.data.status,
          cancelReason: {
            content: "Plans changed",
            staffCancel: false,
          },
        };
      },
    },
    invoice: {
      update: async (args) => {
        calls.push(["invoice.update", args]);
        return args;
      },
    },
    cancelReason: {
      findUnique: async (args) => {
        calls.push(["cancelReason.findUnique", args]);
        return existingReason;
      },
      create: async (args) => {
        calls.push(["cancelReason.create", args]);
        if (failReason) throw new Error("cancel reason failure");
        return { id: 20, ...args.data };
      },
    },
    user: {
      findUnique: async (args) => {
        calls.push(["user.findUnique", args]);
        return actor ? { id: args.where.id } : null;
      },
    },
    payment: {
      findMany: async (args) => { calls.push(["payment.findMany", args]); return []; },
      create: async (args) => { calls.push(["payment.create", args]); return args.data; },
    },
    setting: { findUnique: async () => null },
  };
  return { tx, calls };
}

function reassignmentTx({
  status = "PENDING",
  oldRoomId = 9,
  targetRoomId = 3,
  targetStatus = "VACANT_CLEAN",
  targetActive = true,
  roomTypeActive = true,
  overlap = null,
  duplicateCleaning = null,
  missingRoomId = null,
  assignments = [{ staffId: 11 }],
  failTask = false,
} = {}) {
  const calls = [];
  let bookingReads = 0;
  const booking = {
    id: 8,
    roomId: oldRoomId,
    status,
    checkIn: new Date("2026-09-10T00:00:00.000Z"),
    checkOut: new Date("2026-09-12T00:00:00.000Z"),
  };
  const tx = {
    $queryRaw: async (strings, value) => {
      const sql = strings.join("?").replace(/\s+/g, " ").trim();
      calls.push(["lock", sql, value]);
      if (sql.includes("FROM HousekeepingTask")) return [];
      if (sql.includes("room_id")) return overlap ? [{ id: overlap.id }] : [];
      return value === missingRoomId ? [] : [{ id: value }];
    },
    booking: {
      findFirst: async (args) => {
        calls.push(["booking.findFirst", args]);
        bookingReads += 1;
        if (bookingReads === 1) return status === "NO_SHOW" ? null : booking;
        return overlap;
      },
      update: async (args) => {
        calls.push(["booking.update", args]);
        return { ...booking, roomId: args.data.roomId };
      },
    },
    room: {
      findUnique: async (args) => {
        calls.push(["room.findUnique", args]);
        if (args.where.id === oldRoomId) {
          return { id: oldRoomId, isActive: true, status: "OCCUPIED_CLEAN" };
        }
        return {
          id: targetRoomId,
          isActive: targetActive,
          status: targetStatus,
          roomType: { id: 2, isActive: roomTypeActive },
        };
      },
      update: async (args) => {
        calls.push(["room.update", args]);
        return args;
      },
    },
    housekeepingTask: {
      findFirst: async (args) => {
        calls.push(["housekeeping.findFirst", args]);
        return duplicateCleaning;
      },
      count: async (args) => {
        calls.push(["housekeeping.count", args]);
        return 0;
      },
      create: async (args) => {
        calls.push(["housekeeping.create", args]);
        if (failTask) throw new Error("task failure");
        return { id: 30, ...args.data };
      },
    },
    shift: {
      findFirst: async (args) => {
        calls.push(["shift.findFirst", args]);
        return { id: 5 };
      },
    },
    staffShiftAssignment: {
      findMany: async (args) => {
        calls.push(["assignment.findMany", args]);
        return assignments.map((assignment) => ({
          ...assignment,
          shift: assignment.shift || {
            startTime: new Date("1970-01-01T06:00:00.000Z"),
            endTime: new Date("1970-01-01T22:00:00.000Z"),
          },
        }));
      },
    },
  };
  return { tx, calls };
}

test("cancellation reason is required and trimmed", () => {
  assert.deepEqual(mapBookingCancellationRequest({ reason: "  Plans changed  " }), {
    reason: "Plans changed",
  });
  for (const reason of [undefined, null, "", "   "]) {
    assert.throws(
      () => mapBookingCancellationRequest({ reason }),
      (error) => error.code === "REQUIRED_FIELD",
    );
  }
});

test("customer cancellation locks Booking and Invoice and atomically persists attribution", async () => {
  const { tx, calls } = cancellationTx();
  const result = await cancelBookingInTransaction(tx, {
    bookingId: 8,
    actorId: 41,
    reason: "Plans changed",
    staffCancel: false,
  });
  assert.equal(result.status, "CANCELLED");
  const locks = calls.filter(([name]) => name === "lock");
  assert.match(locks[0][1], /Booking/);
  assert.match(locks[1][1], /Invoice/);
  assert.deepEqual(
    calls.find(([name]) => name === "booking.findFirst")[1].where.customer,
    { is: { userId: 41 } },
  );
  assert.deepEqual(calls.find(([name]) => name === "invoice.update")[1].data, {
    status: "CANCELLED",
  });
  assert.deepEqual(calls.find(([name]) => name === "cancelReason.create")[1].data, {
    bookingId: 8,
    userId: 41,
    content: "Plans changed",
    staffCancel: false,
  });
  assert.equal(calls.some(([name]) => name === "room.update"), false);
});

test("staff cancellation uses authenticated User attribution and staffCancel true", async () => {
  const { tx, calls } = cancellationTx({ status: "CONFIRMED" });
  await cancelBookingInTransaction(tx, {
    bookingId: 8,
    actorId: 7,
    reason: "Hotel operation",
    staffCancel: true,
  });
  const lookup = calls.find(([name]) => name === "booking.findFirst")[1];
  assert.equal(lookup.where.customer, undefined);
  assert.equal(calls.find(([name]) => name === "cancelReason.create")[1].data.staffCancel, true);
  assert.equal(calls.find(([name]) => name === "cancelReason.create")[1].data.userId, 7);
});

test("staff may cancel OVERDUE while customer cancellation remains forbidden", async () => {
  const staff = cancellationTx({ status: "OVERDUE" });
  assert.equal((await cancelBookingInTransaction(staff.tx, {
    bookingId: 8, actorId: 7, reason: "Hotel operation", staffCancel: true,
  })).status, "CANCELLED");
  const customer = cancellationTx({ status: "OVERDUE" });
  await assert.rejects(
    cancelBookingInTransaction(customer.tx, { bookingId: 8, actorId: 7, reason: "x" }),
    (error) => error.code === "INVALID_BOOKING_STATUS",
  );
});

test("only PENDING and CONFIRMED may be cancelled and repeated cancellation is explicit", async () => {
  for (const status of ["CHECKED_IN", "CHECKED_OUT"]) {
    const { tx, calls } = cancellationTx({ status });
    await assert.rejects(
      cancelBookingInTransaction(tx, { bookingId: 8, actorId: 1, reason: "x" }),
      (error) => error.code === "INVALID_BOOKING_STATUS",
    );
    assert.equal(calls.some(([name]) => name.endsWith(".update") || name === "cancelReason.create"), false);
  }
  const cancelled = cancellationTx({ status: "CANCELLED" });
  await assert.rejects(
    cancelBookingInTransaction(cancelled.tx, { bookingId: 8, actorId: 1, reason: "x" }),
    (error) => error.code === "BOOKING_ALREADY_CANCELLED",
  );
  const noShow = cancellationTx({ status: "NO_SHOW" });
  await assert.rejects(
    cancelBookingInTransaction(noShow.tx, { bookingId: 8, actorId: 1, reason: "x" }),
    (error) => error.code === "BOOKING_NOT_FOUND",
  );
});

test("cross-customer cancellation is indistinguishable from missing Booking", async () => {
  for (const options of [{ owned: false }, { status: "NO_SHOW" }]) {
    const { tx } = cancellationTx(options);
    await assert.rejects(
      cancelBookingInTransaction(tx, { bookingId: 8, actorId: 99, reason: "x" }),
      (error) => error.code === "BOOKING_NOT_FOUND",
    );
  }
});

test("existing CancelReason and missing Invoice fail without partial writes", async () => {
  for (const [options, code] of [
    [{ existingReason: { id: 2 } }, "CANCEL_REASON_ALREADY_EXISTS"],
    [{ invoice: false }, "INVOICE_NOT_FOUND"],
  ]) {
    const { tx, calls } = cancellationTx(options);
    await assert.rejects(
      cancelBookingInTransaction(tx, { bookingId: 8, actorId: 1, reason: "x" }),
      (error) => error.code === code,
    );
    assert.equal(calls.some(([name]) => name.endsWith(".update") || name === "cancelReason.create"), false);
  }
});

test("cancellation leaves Room Promotion and history untouched and creates no refund without collections", async () => {
  const { tx, calls } = cancellationTx();
  await cancelBookingInTransaction(tx, { bookingId: 8, actorId: 1, reason: "x" });
  assert.equal(calls.some(([name]) => /room|promotion/i.test(name)), false);
  assert.equal(calls.some(([name]) => name === "payment.create"), false);
  assert.equal(calls.some(([name]) => name.includes("delete")), false);
});

test("cancellation wrapper opens exactly one transaction and propagates task failure", async () => {
  const first = cancellationTx();
  let transactions = 0;
  const client = { $transaction: async (callback) => {
    transactions += 1;
    return callback(first.tx);
  } };
  assert.equal((await cancelBooking(client, {
    bookingId: 8,
    actorId: 1,
    body: { reason: "x" },
  })).status, "CANCELLED");
  assert.equal(transactions, 1);
  const failed = cancellationTx({ failReason: true });
  await assert.rejects(
    cancelBookingInTransaction(failed.tx, { bookingId: 8, actorId: 1, reason: "x" }),
    /cancel reason failure/,
  );
  assert.equal(failed.calls.some(([name]) => name === "booking.update"), false);
});

test("generic staff PATCH accepts roomId only and blocks every lifecycle field", () => {
  assert.deepEqual(mapBookingReassignmentRequest({ roomId: "3" }), { roomId: 3 });
  for (const body of [
    {},
    { status: "CANCELLED" },
    { status: "CHECKED_IN" },
    { status: "CHECKED_OUT" },
    { status: "CONFIRMED" },
    { status: "NO_SHOW" },
    { status: "OVERDUE" },
    { roomId: 3, status: "PENDING" },
    { roomId: 3, invoiceStatus: "DONE" },
    { roomId: 3, customerId: 2 },
    { roomId: 3, total: 1 },
    { roomId: 3, cancelReason: "x" },
  ]) {
    assert.throws(
      () => mapBookingReassignmentRequest(body),
      (error) => error.code === "INVALID_BOOKING_UPDATE",
    );
  }
});

test("pre-check-in reassignment changes only Booking after target validation and overlap check", async () => {
  for (const status of ["PENDING", "CONFIRMED"]) {
    const { tx, calls } = reassignmentTx({ status });
    const result = await reassignBookingRoomInTransaction(tx, {
      bookingId: 8,
      targetRoomId: 3,
      now: new Date("2026-09-10T00:00:00.000Z"),
    });
    assert.equal(result.roomId, 3);
    assert.equal(calls.some(([name]) => name === "room.update"), false);
    assert.equal(calls.some(([name]) => name === "housekeeping.create"), false);
    const overlapCall = calls.filter(([name]) => name === "booking.findFirst")[1][1];
    assert.deepEqual(overlapCall.where.status.in, ["PENDING", "CONFIRMED", "OVERDUE", "CHECKED_IN"]);
    assert.deepEqual(overlapCall.where.id, { not: 8 });
    assert.deepEqual(overlapCall.where.checkIn, { lt: new Date("2026-09-12T00:00:00.000Z") });
    assert.deepEqual(overlapCall.where.checkOut, { gt: new Date("2026-09-10T00:00:00.000Z") });
    assert.equal(calls.some(([name]) => /invoice|payment|promotion/i.test(name)), false);
  }
});

test("Room locks use ascending IDs and overlap is checked only after both locks", async () => {
  for (const [oldRoomId, targetRoomId, expected] of [
    [9, 3, [3, 9]],
    [2, 8, [2, 8]],
  ]) {
    const { tx, calls } = reassignmentTx({ oldRoomId, targetRoomId });
    await reassignBookingRoomInTransaction(tx, { bookingId: 8, targetRoomId });
    const roomLocks = calls.filter(([name, sql]) => name === "lock" && /Room/.test(sql));
    assert.deepEqual(roomLocks.map(([, , value]) => value), expected);
    const lastLockIndex = calls.lastIndexOf(roomLocks.at(-1));
    const overlapIndex = calls.findIndex(
      ([name, args]) => name === "booking.findFirst" && args.where.id?.not === 8,
    );
    assert.ok(overlapIndex > lastLockIndex);
    assert.ok(calls.findIndex(([name, sql]) => name === "lock" && sql.includes("room_id")) > overlapIndex);
  }
});

test("reassignment overlap starts at the later of Booking check-in and hotel today", async () => {
  const { tx, calls } = reassignmentTx({ status: "CHECKED_IN" });
  await reassignBookingRoomInTransaction(tx, {
    bookingId: 8,
    targetRoomId: 3,
    now: new Date("2026-09-11T05:00:00.000Z"),
  });
  const overlapCall = calls.filter(([name]) => name === "booking.findFirst")[1][1];
  assert.equal(
    overlapCall.where.checkOut.gt.toISOString(),
    "2026-09-11T00:00:00.000Z",
  );
});

test("target overlap inactive Room inactive RoomType and incompatible status are rejected", async () => {
  for (const [options, code] of [
    [{ overlap: { id: 99 } }, "BOOKING_ALREADY_EXISTS"],
    [{ targetActive: false }, "ROOM_INACTIVE"],
    [{ roomTypeActive: false }, "ROOM_TYPE_INACTIVE"],
    [{ targetStatus: "VACANT_DIRTY" }, "ROOM_NOT_VACANT_CLEAN"],
  ]) {
    const { tx, calls } = reassignmentTx(options);
    await assert.rejects(
      reassignBookingRoomInTransaction(tx, { bookingId: 8, targetRoomId: 3 }),
      (error) => error.code === code,
    );
    assert.equal(calls.some(([name]) => name.endsWith(".update") || name === "housekeeping.create"), false);
  }
});

test("missing current or target Room is a not-found failure before mutation", async () => {
  for (const missingRoomId of [9, 3]) {
    const { tx, calls } = reassignmentTx({ missingRoomId });
    await assert.rejects(
      reassignBookingRoomInTransaction(tx, { bookingId: 8, targetRoomId: 3 }),
      (error) => error.code === "ROOM_NOT_FOUND",
    );
    assert.equal(calls.some(([name]) => name.endsWith(".update") || name === "housekeeping.create"), false);
  }
});

test("OVERDUE and terminal states are rejected while NO_SHOW remains hidden", async () => {
  for (const status of ["OVERDUE", "CHECKED_OUT", "CANCELLED", "NO_SHOW"]) {
    const { tx } = reassignmentTx({ status });
    await assert.rejects(
      reassignBookingRoomInTransaction(tx, { bookingId: 8, targetRoomId: 3 }),
      (error) => error.code === (status === "NO_SHOW" ? "BOOKING_NOT_FOUND" : "INVALID_BOOKING_STATUS"),
    );
  }
  const same = reassignmentTx({ oldRoomId: 3, targetRoomId: 3 });
  await assert.rejects(
    reassignBookingRoomInTransaction(same.tx, { bookingId: 8, targetRoomId: 3 }),
    (error) => error.code === "ROOM_UNCHANGED",
  );
});

test("checked-in reassignment dirties old Room, creates one cleaning and occupies target", async () => {
  const now = new Date("2026-09-02T05:30:00.000Z");
  const { tx, calls } = reassignmentTx({ status: "CHECKED_IN" });
  await reassignBookingRoomInTransaction(tx, { bookingId: 8, targetRoomId: 3, now });
  const roomUpdates = calls.filter(([name]) => name === "room.update");
  assert.deepEqual(roomUpdates.map(([, args]) => args), [
    { where: { id: 9 }, data: { status: "VACANT_DIRTY" } },
    { where: { id: 3 }, data: { status: "OCCUPIED_CLEAN" } },
  ]);
  const tasks = calls.filter(([name]) => name === "housekeeping.create");
  assert.equal(tasks.length, 1);
  assert.deepEqual(tasks[0][1].data, {
    bookingId: 8,
    roomId: 9,
    type: "CLEANING",
    status: "PENDING",
    workDate: new Date("2026-09-02T00:00:00.000Z"),
    staffId: 11,
  });
});

test("unfinished old-Room cleaning prevents duplicate checked-in reassignment", async () => {
  const { tx, calls } = reassignmentTx({
    status: "CHECKED_IN",
    duplicateCleaning: { id: 1 },
  });
  await assert.rejects(
    reassignBookingRoomInTransaction(tx, { bookingId: 8, targetRoomId: 3 }),
    (error) => error.code === "HOUSEKEEPING_TASK_ALREADY_EXISTS",
  );
  assert.equal(calls.some(([name]) => name.endsWith(".update") || name === "housekeeping.create"), false);
});

test("checked-in task failure prevents later target occupancy and Booking reassignment", async () => {
  const { tx, calls } = reassignmentTx({ status: "CHECKED_IN", failTask: true });
  await assert.rejects(
    reassignBookingRoomInTransaction(tx, { bookingId: 8, targetRoomId: 3 }),
    /task failure/,
  );
  assert.equal(calls.filter(([name]) => name === "room.update").length, 1);
  assert.equal(calls.some(([name]) => name === "booking.update"), false);
});

test("reassignment wrapper uses one transaction without nesting or retry", async () => {
  const { tx } = reassignmentTx();
  let transactions = 0;
  const client = { $transaction: async (callback) => {
    transactions += 1;
    return callback(tx);
  } };
  assert.equal((await reassignBookingRoom(client, {
    bookingId: 8,
    body: { roomId: 3 },
  })).roomId, 3);
  assert.equal(transactions, 1);
});

test("focused cancel routes require auth and staff cancellation requires BOOKING_UPDATE", () => {
  const customer = bookingsRouter.stack.find(
    (layer) => layer.route?.path === "/:id/cancel" && layer.route.methods.patch,
  );
  const staff = adminBookingsRouter.stack.find(
    (layer) => layer.route?.path === "/:id/cancel" && layer.route.methods.patch,
  );
  assert.ok(customer);
  assert.equal(customer.route.stack.length, 2);
  assert.ok(staff);
  assert.equal(staff.route.stack[1].handle.requiredPermission, "BOOKING_UPDATE");
  assert.equal(
    bookingsRouter.stack.some((layer) => layer.route?.path === "/:id" && layer.route.methods.patch),
    false,
  );
});

test("canonical reassignment route remains staff-only with BOOKING_UPDATE", () => {
  const route = adminBookingsRouter.stack.find(
    (layer) => layer.route?.path === "/:id" && layer.route.methods.patch,
  );
  assert.ok(route);
  assert.equal(route.route.stack[1].handle.requiredPermission, "BOOKING_UPDATE");
  assert.equal(route.route.stack.at(-1).handle.name, "reassignStaffBooking");
  assert.equal(
    bookingsRouter.stack.some((layer) => layer.route?.path === "/:id" && layer.route.methods.patch),
    false,
  );
});

test("domain errors are mapped while raw transaction failures remain private", () => {
  assert.deepEqual(
    mapBookingCancellationError({ code: "BOOKING_ALREADY_CANCELLED", message: "Booking is already cancelled" }),
    { status: 400, message: "Booking is already cancelled" },
  );
  assert.deepEqual(
    mapBookingCancellationError(new Error("raw SQL")),
    { status: 500, message: "Internal server error" },
  );
  assert.deepEqual(
    mapBookingReassignmentError({ code: "BOOKING_ALREADY_EXISTS", message: "Target Room unavailable" }),
    { status: 409, message: "Target Room unavailable" },
  );
  assert.deepEqual(
    mapBookingReassignmentError(new Error("raw SQL")),
    { status: 500, message: "Internal server error" },
  );
});
