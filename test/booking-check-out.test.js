import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { adminBookingsRouter } from "../src/routes/booking.routes.js";
import {
  calculateCheckOutFinancials,
  checkOutBooking,
  checkOutBookingInTransaction,
  mapBookingCheckOutError,
} from "../src/services/booking/stay.service.js";
import { selectAvailableHousekeepingStaff } from "../src/services/housekeeping.service.js";
import { mapBookingReassignmentRequest } from "../src/services/booking/reassign.service.js";

const money = (value) => new Prisma.Decimal(value);

function invoice({ items, payments, discountAmount = "10.00", paidAmount = "9999.00" } = {}) {
  return {
    id: 12,
    status: "ACTIVE",
    subtotal: money("9999.00"),
    discountAmount: money(discountAmount),
    remainingAmount: money("9999.00"),
    paidAmount: money(paidAmount),
    items: items || [
      { type: "ROOM", unitPrice: money("60.00"), quantity: 2 },
      { type: "SERVICE", unitPrice: money("20.00"), quantity: 1 },
      { type: "FEE", unitPrice: money("5.00"), quantity: 2 },
      { type: "TAX", unitPrice: money("10.00"), quantity: 1 },
    ],
    payments: payments || [
      { type: "DEPOSIT", status: "SUCCESS", amount: money("50.00") },
      { type: "SERVICE_PAYMENT", status: "SUCCESS", amount: money("100.00") },
    ],
  };
}

function transaction({
  status = "CHECKED_IN",
  room = { id: 4, status: "OCCUPIED_CLEAN" },
  invoiceValue = invoice(),
  invoiceLock = true,
  inspection = { id: 30 },
  duplicateCleaning = null,
  assignments = [{ staffId: 9 }, { staffId: 10 }],
  workloads = { 9: 3, 10: 1 },
  failCreate = false,
} = {}) {
  const calls = [];
  let housekeepingReads = 0;
  const tx = {
    $queryRaw: async (strings, id) => {
      const sql = strings.join("?").replace(/\s+/g, " ").trim();
      calls.push(["lock", sql, id]);
      if (sql.includes("FROM Invoice")) return invoiceLock ? [{ id: 12 }] : [];
      if (sql.includes("FROM HousekeepingTask"))
        return Array.from({ length: workloads[id] || 0 }, (_, index) => ({ id: index + 1 }));
      return [{ id }];
    },
    booking: {
      findFirst: async (args) => {
        calls.push(["booking.findFirst", args]);
        return status === "NO_SHOW" ? null : { id: 8, roomId: 4, status };
      },
      update: async (args) => {
        calls.push(["booking.update", args]);
        return { id: 8, roomId: 4, status: "CHECKED_OUT", invoice: invoiceValue };
      },
    },
    room: {
      findFirst: async (args) => {
        calls.push(["room.findFirst", args]);
        return room;
      },
      update: async (args) => {
        calls.push(["room.update", args]);
        return { ...room, ...args.data };
      },
    },
    invoice: {
      findUnique: async (args) => {
        calls.push(["invoice.findUnique", args]);
        return invoiceValue;
      },
      update: async (args) => {
        calls.push(["invoice.update", args]);
        return { ...invoiceValue, ...args.data };
      },
    },
    housekeepingTask: {
      findFirst: async (args) => {
        calls.push(["housekeeping.findFirst", args]);
        housekeepingReads += 1;
        return housekeepingReads === 1 ? inspection : duplicateCleaning;
      },
      count: async (args) => {
        calls.push(["housekeeping.count", args]);
        return workloads[args.where.staffId] || 0;
      },
      create: async (args) => {
        calls.push(["housekeeping.create", args]);
        if (failCreate) throw new Error("DB task failure");
        return { id: 40, ...args.data };
      },
    },
    shift: {
      findFirst: async (args) => {
        calls.push(["shift.findFirst", args]);
        return { id: 2 };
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

test("checkout totals include every item but count only SUCCESS collection Payments", () => {
  const value = invoice({
    payments: [
      { type: "DEPOSIT", status: "SUCCESS", amount: money(50) },
      { type: "ROOM_PAYMENT", status: "SUCCESS", amount: money(50) },
      { type: "SERVICE_PAYMENT", status: "SUCCESS", amount: money(50) },
      { type: "REFUND", status: "SUCCESS", amount: money(60) },
      { type: "ROOM_PAYMENT", status: "PENDING", amount: money(999) },
      { type: "ROOM_PAYMENT", status: "FAILED", amount: money(999) },
    ],
  });
  const totals = calculateCheckOutFinancials(value);
  assert.ok(totals.subtotal.equals("160.00"));
  assert.ok(totals.payableAmount.equals("150.00"));
  assert.ok(totals.successfulPaidAmount.equals("150.00"));
  assert.ok(totals.refundedAmount.equals("60.00"));
  assert.ok(totals.netPaid.equals("90.00"));
  assert.equal(totals.eligible, true);
});

test("SUCCESS REFUND cannot make an underpaid Invoice eligible for checkout", () => {
  const totals = calculateCheckOutFinancials(invoice({
    payments: [
      { type: "ROOM_PAYMENT", status: "SUCCESS", amount: money(100) },
      { type: "REFUND", status: "SUCCESS", amount: money(1000) },
    ],
  }));
  assert.ok(totals.payableAmount.equals("150.00"));
  assert.ok(totals.grossCollected.equals("100.00"));
  assert.equal(totals.eligible, false);
});

test("below exact and above checkout totals use Decimal-safe comparison", () => {
  const value = invoice({
    items: [{ type: "ROOM", unitPrice: money("66.665"), quantity: 2 }],
    discountAmount: "33.33",
    payments: [{ type: "DEPOSIT", status: "SUCCESS", amount: money("100.00") }],
  });
  let totals = calculateCheckOutFinancials(value);
  assert.ok(totals.payableAmount.equals("100.01"));
  assert.equal(totals.eligible, false);
  value.payments.push({ type: "ROOM_PAYMENT", status: "SUCCESS", amount: money("0.01") });
  totals = calculateCheckOutFinancials(value);
  assert.equal(totals.eligible, true);
  value.payments.push({ type: "SERVICE_PAYMENT", status: "SUCCESS", amount: money("5.00") });
  assert.equal(calculateCheckOutFinancials(value).eligible, true);
});

test("discountAmount covers manual automatic and stacked snapshots without mutating history", () => {
  const value = invoice({
    items: [{ type: "ROOM", unitPrice: money(200), quantity: 1 }],
    discountAmount: "75.00",
    payments: [{ type: "ROOM_PAYMENT", status: "SUCCESS", amount: money(125) }],
  });
  value.invoicePromotions = [{ id: 1 }, { id: 2 }];
  assert.equal(calculateCheckOutFinancials(value).eligible, true);
  assert.deepEqual(value.invoicePromotions, [{ id: 1 }, { id: 2 }]);
});

test("transitional paidAmount is never authoritative", () => {
  const value = invoice({ payments: [], paidAmount: "999999.00", discountAmount: "0.00" });
  const totals = calculateCheckOutFinancials(value);
  assert.ok(totals.successfulPaidAmount.equals(0));
  assert.equal(totals.eligible, false);
});

test("successful checkout locks Booking Room Invoice then writes all effects on one tx", async () => {
  const now = new Date("2026-09-02T05:30:00.000Z");
  const { tx, calls } = transaction();
  const result = await checkOutBookingInTransaction(tx, 8, now);
  assert.equal(result.status, "CHECKED_OUT");
  const locks = calls.filter(([name]) => name === "lock");
  assert.match(locks[0][1], /FROM Booking/);
  assert.match(locks[1][1], /FROM Room/);
  assert.match(locks[2][1], /FROM Invoice/);
  assert.equal(calls.find(([name]) => name === "room.update")[1].data.status, "VACANT_DIRTY");
  const invoiceUpdate = calls.find(([name]) => name === "invoice.update")[1].data;
  assert.equal(invoiceUpdate.status, "DONE");
  assert.ok(invoiceUpdate.remainingAmount.equals(0));
  assert.equal(invoiceUpdate.paidAt, now);
  assert.equal(calls.find(([name]) => name === "booking.update")[1].data.status, "CHECKED_OUT");
});

test("inspection uses same Booking plus INSPECTION and internal DONE only", async () => {
  const { tx, calls } = transaction();
  await checkOutBookingInTransaction(tx, 8);
  const query = calls.find(([name]) => name === "housekeeping.findFirst")[1].where;
  assert.deepEqual(query, { bookingId: 8, type: "INSPECTION", status: "DONE" });
  assert.equal(query.roomId, undefined);
  assert.equal(query.staffId, undefined);
});

test("missing PENDING IN_PROGRESS or other-Booking inspection is rejected", async () => {
  for (const inspection of [null, null, null, null]) {
    const { tx, calls } = transaction({ inspection });
    await assert.rejects(
      checkOutBookingInTransaction(tx, 8),
      (error) => error.code === "INSPECTION_TASK_REQUIRED_FOR_CHECKOUT",
    );
    assert.equal(calls.some(([name]) => name.endsWith(".update") || name === "housekeeping.create"), false);
  }
});

test("any matching DONE inspection suffices and multiple tasks do not require latest or same Room", async () => {
  const { tx } = transaction({ inspection: { id: 99, roomId: 999, staffId: null } });
  assert.equal((await checkOutBookingInTransaction(tx, 8)).status, "CHECKED_OUT");
});

test("only CHECKED_IN may checkout; NO_SHOW is not found and repeated checkout is rejected", async () => {
  for (const status of ["PENDING", "CONFIRMED", "CANCELLED", "CHECKED_OUT", "NO_SHOW"]) {
    const { tx, calls } = transaction({ status });
    await assert.rejects(
      checkOutBookingInTransaction(tx, 8),
      (error) => error.code === (status === "NO_SHOW" ? "BOOKING_NOT_FOUND" : "INVALID_BOOKING_STATUS"),
    );
    assert.equal(calls.some(([name]) => name.endsWith(".update") || name === "housekeeping.create"), false);
  }
});

test("missing Room Invoice incomplete payment and duplicate cleaning reject before mutation", async () => {
  const scenarios = [
    [transaction({ room: null }), "ROOM_NOT_FOUND"],
    [transaction({ invoiceLock: false }), "INVOICE_NOT_FOUND"],
    [transaction({ invoiceValue: invoice({ payments: [] }) }), "INVOICE_NOT_FULLY_PAID"],
    [transaction({ duplicateCleaning: { id: 55 } }), "HOUSEKEEPING_TASK_ALREADY_EXISTS"],
  ];
  for (const [{ tx, calls }, code] of scenarios) {
    await assert.rejects(checkOutBookingInTransaction(tx, 8), (error) => error.code === code);
    assert.equal(calls.some(([name]) => name.endsWith(".update") || name === "housekeeping.create"), false);
  }
});

test("checkout creates exactly one PENDING Booking-linked Room cleaning task", async () => {
  const now = new Date("2026-09-02T05:30:00.000Z");
  const { tx, calls } = transaction();
  await checkOutBookingInTransaction(tx, 8, now);
  const creations = calls.filter(([name]) => name === "housekeeping.create");
  assert.equal(creations.length, 1);
  assert.deepEqual(creations[0][1].data, {
    bookingId: 8,
    roomId: 4,
    type: "CLEANING",
    status: "PENDING",
    workDate: new Date("2026-09-02T00:00:00.000Z"),
    staffId: 10,
  });
});

test("automatic assignment chooses current housekeeping staff with least unfinished work", async () => {
  const now = new Date("2026-09-02T05:30:00.000Z");
  const { tx, calls } = transaction();
  assert.deepEqual(await selectAvailableHousekeepingStaff(tx, now), {
    staffId: 10,
    workDate: new Date("2026-09-02T00:00:00.000Z"),
  });
  assert.deepEqual(calls.find(([name]) => name === "assignment.findMany")[1].where, {
    workDate: new Date("2026-09-02T00:00:00.000Z"),
    position: "HOUSEKEEPING",
    staff: {
      is: {
        position: "HOUSEKEEPING",
        user: { is: { isActive: true } },
      },
    },
  });
});

test("no current eligible housekeeping staff leaves cleaning unassigned", async () => {
  const { tx } = transaction({ assignments: [] });
  const result = await selectAvailableHousekeepingStaff(tx, new Date("2026-09-02T05:30:00Z"));
  assert.equal(result.staffId, null);
});

test("task creation failure rejects the transaction before a Booking result is returned", async () => {
  const { tx, calls } = transaction({ failCreate: true });
  await assert.rejects(checkOutBookingInTransaction(tx, 8), /DB task failure/);
  assert.equal(calls.some(([name]) => name === "booking.update"), false);
});

test("wrapper uses one transaction with no nested transaction or retry", async () => {
  const { tx } = transaction();
  let count = 0;
  const client = { $transaction: async (callback) => {
    count += 1;
    return callback(tx);
  } };
  assert.equal((await checkOutBooking(client, 8)).status, "CHECKED_OUT");
  assert.equal(count, 1);
});

test("focused route requires BOOKING_UPDATE and generic PATCH cannot perform CHECKED_OUT", () => {
  const focused = adminBookingsRouter.stack.find(
    (layer) => layer.route?.path === "/:id/check-out" && layer.route.methods.patch,
  );
  assert.ok(focused);
  assert.equal(focused.route.stack[1].handle.requiredPermission, "BOOKING_UPDATE");
  assert.throws(
    () => mapBookingReassignmentRequest({ status: "CHECKED_OUT" }),
    (error) => error.code === "INVALID_BOOKING_UPDATE",
  );
});

test("checkout errors map domain failures and hide raw transaction details", () => {
  assert.deepEqual(mapBookingCheckOutError({ code: "INVOICE_NOT_FULLY_PAID", message: "Invoice is not fully paid" }), { status: 400, message: "Invoice is not fully paid" });
  assert.deepEqual(mapBookingCheckOutError({ code: "ROOM_NOT_FOUND", message: "Room not found" }), { status: 404, message: "Room not found" });
  assert.deepEqual(mapBookingCheckOutError(new Error("raw SELECT failure")), { status: 500, message: "Internal server error" });
});

test("Housekeeping date index no longer blocks valid separate Booking-linked cleanings", async () => {
  const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  const migration = await readFile(
    new URL("../prisma/migrations/20260902150000_checkout_housekeeping_compatibility/migration.sql", import.meta.url),
    "utf8",
  );
  assert.match(schema, /@@index\(\[roomId, workDate, type\]\)/);
  assert.doesNotMatch(schema, /@@unique\(\[roomId, workDate, type\]\)/);
  assert.match(migration, /DROP INDEX `HousekeepingTask_room_id_work_date_type_key`/);
  assert.match(migration, /CREATE INDEX `HousekeepingTask_room_id_work_date_type_idx`/);
});
