import assert from "node:assert/strict";
import test from "node:test";

import { adminBookingsRouter } from "../src/routes/booking.routes.js";
import {
  mapBookingNoShowResolutionError,
  resolveOverdueBookingNoShow,
  resolveOverdueBookingNoShowInTransaction,
} from "../src/services/booking/no-show.service.js";
import { BLOCKING_BOOKING_STATUSES } from "../src/constants/booking.constants.js";
import { parseBookingStatusFilter } from "../src/validators/booking.validator.js";
import { CURRENT_BLOCKING_BOOKING_STATUSES } from "../src/constants/room.constants.js";
import {
  BOOKING_OVERDUE_CRON,
  BOOKING_OVERDUE_TIME_ZONE,
} from "../src/jobs/booking-overdue.job.js";
import {
  overdueHotelToday,
  transitionPaidConfirmedBookingOverdue,
} from "../src/services/booking/expiration.service.js";

function overdueTx({ status = "CONFIRMED", checkOut = "2026-09-05", payment = true } = {}) {
  const calls = [];
  const tx = {
    $queryRaw: async (...args) => { calls.push(["lock", ...args]); return [{ id: 8 }]; },
    booking: {
      findUnique: async (args) => {
        calls.push(["findUnique", args]);
        return { id: 8, status, checkOut: new Date(`${checkOut}T00:00:00.000Z`) };
      },
      updateMany: async (args) => { calls.push(["updateMany", args]); return { count: 1 }; },
    },
    payment: {
      findFirst: async (args) => { calls.push(["payment", args]); return payment ? { id: 12 } : null; },
    },
  };
  return { tx, calls };
}

test("OVERDUE clock uses Vietnam calendar date and daily 12:01 schedule", () => {
  assert.equal(overdueHotelToday("2026-09-05T17:30:00.000Z").toISOString(), "2026-09-06T00:00:00.000Z");
  assert.equal(BOOKING_OVERDUE_CRON, "1 12 * * *");
  assert.equal(BOOKING_OVERDUE_TIME_ZONE, "Asia/Ho_Chi_Minh");
});

test("paid past CONFIRMED Booking becomes OVERDUE with Booking-first recheck", async () => {
  const { tx, calls } = overdueTx();
  const result = await transitionPaidConfirmedBookingOverdue(tx, {
    bookingId: 8,
    hotelToday: new Date("2026-09-06T00:00:00.000Z"),
  });
  assert.deepEqual(result, { transitioned: true, reason: "PAID_STAY_OVERDUE" });
  assert.equal(calls[0][0], "lock");
  assert.deepEqual(calls.find(([name]) => name === "payment")[1].where.type.in,
    ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT"]);
  assert.deepEqual(calls.find(([name]) => name === "updateMany")[1].data, { status: "OVERDUE" });
});

test("same-day, unresolved state, and missing collection success remain unchanged", async () => {
  for (const options of [
    { checkOut: "2026-09-06" },
    { status: "CHECKED_IN" },
    { status: "CANCELLED" },
    { status: "NO_SHOW" },
    { payment: false },
  ]) {
    const { tx, calls } = overdueTx(options);
    const result = await transitionPaidConfirmedBookingOverdue(tx, {
      bookingId: 8,
      hotelToday: new Date("2026-09-06T00:00:00.000Z"),
    });
    assert.equal(result.transitioned, false);
    assert.equal(calls.some(([name]) => name === "updateMany"), false);
  }
});

test("manual no-show accepts only OVERDUE and changes only Booking status", async () => {
  const calls = [];
  let reads = 0;
  const tx = {
    $queryRaw: async () => [{ id: 8 }],
    booking: {
      findUnique: async (args) => {
        calls.push(["findUnique", args]);
        reads += 1;
        return reads === 1 ? { id: 8, status: "OVERDUE" } : { id: 8, status: "NO_SHOW" };
      },
      updateMany: async (args) => { calls.push(["updateMany", args]); return { count: 1 }; },
    },
  };
  const result = await resolveOverdueBookingNoShowInTransaction(tx, 8);
  assert.equal(result.status, "NO_SHOW");
  assert.deepEqual(calls.find(([name]) => name === "updateMany")[1].data, { status: "NO_SHOW" });
  assert.deepEqual(Object.keys(tx), ["$queryRaw", "booking"]);
});

test("manual no-show rejects missing, repeated, and every non-OVERDUE state", async () => {
  for (const status of [null, "PENDING", "CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "CANCELLED", "NO_SHOW"]) {
    const tx = {
      $queryRaw: async () => [{ id: 8 }],
      booking: {
        findUnique: async () => status == null ? null : { id: 8, status },
        updateMany: async () => assert.fail("must not mutate"),
      },
    };
    await assert.rejects(
      resolveOverdueBookingNoShowInTransaction(tx, 8),
      (error) => error.code === (status == null ? "BOOKING_NOT_FOUND" : "INVALID_BOOKING_STATUS"),
    );
  }
});

test("manual no-show uses one default transaction and maps conditional races", async () => {
  let transactions = 0;
  const client = { $transaction: async (callback) => {
    transactions += 1;
    return callback({
      $queryRaw: async () => [{ id: 8 }],
      booking: {
        findUnique: async () => ({ id: 8, status: "OVERDUE" }),
        updateMany: async () => ({ count: 0 }),
      },
    });
  } };
  await assert.rejects(resolveOverdueBookingNoShow(client, 8),
    (error) => error.code === "BOOKING_STATE_CHANGED");
  assert.equal(transactions, 1);
  assert.deepEqual(
    mapBookingNoShowResolutionError({ code: "BOOKING_STATE_CHANGED", message: "Booking state changed" }),
    { status: 409, message: "Booking state changed" },
  );
});

test("staff status filter is strict and availability keeps OVERDUE unresolved", () => {
  assert.equal(parseBookingStatusFilter("OVERDUE"), "OVERDUE");
  assert.equal(parseBookingStatusFilter(), null);
  for (const value of ["overdue", "DONE", " OVERDUE "])
    assert.throws(() => parseBookingStatusFilter(value), (error) => error.code === "INVALID_BOOKING_STATUS_FILTER");
  assert.ok(BLOCKING_BOOKING_STATUSES.includes("OVERDUE"));
  assert.ok(CURRENT_BLOCKING_BOOKING_STATUSES.includes("OVERDUE"));
});

test("manual no-show route requires permission and operational staff role", () => {
  const layer = adminBookingsRouter.stack.find((item) =>
    item.route?.path === "/:id/no-show" && item.route.methods.patch);
  assert.ok(layer);
  assert.equal(layer.route.stack[1].handle.requiredPermission, "BOOKING_UPDATE");
  assert.deepEqual(layer.route.stack[2].handle.requiredRoles,
    ["ADMIN", "MANAGER", "RECEPTIONIST"]);
  assert.equal(layer.route.stack.at(-1).handle.name, "markStaffBookingNoShow");

  const roleMiddleware = layer.route.stack[2].handle;
  for (const roleName of ["ADMIN", "MANAGER", "RECEPTIONIST"]) {
    let nextCalled = false;
    roleMiddleware({ user: { roleName } }, {}, () => { nextCalled = true; });
    assert.equal(nextCalled, true, roleName);
  }
  for (const roleName of ["HOUSEKEEPING", "USER"]) {
    let status;
    const res = {
      status(code) { status = code; return this; },
      json() { return this; },
    };
    roleMiddleware({ user: { roleName } }, res, () => assert.fail("must deny"));
    assert.equal(status, 403, roleName);
  }
  let anonymousStatus;
  roleMiddleware({}, {
    status(code) { anonymousStatus = code; return this; },
    json() { return this; },
  }, () => assert.fail("must deny anonymous"));
  assert.equal(anonymousStatus, 401);
});
