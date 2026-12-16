import assert from "node:assert/strict";
import test from "node:test";

import {
  createHousekeepingTask,
  createHousekeepingTaskInTransaction,
  lockHousekeepingStaffRows,
} from "../src/services/housekeeping.service.js";

const now = new Date("2026-09-04T03:00:00.000Z");
const shift = { startTime: new Date("1970-01-01T06:00:00.000Z"), endTime: new Date("1970-01-01T14:00:00.000Z") };

function txClient({ duplicate = null, assignments = [], workloads = {}, staff = {} } = {}) {
  const calls = [];
  return {
    calls,
    $queryRaw: async (parts, ...values) => {
      const sql = String.raw({ raw: parts }, ...values.map(() => "?"));
      calls.push(["lock", sql, values]);
      if (sql.includes("FROM HousekeepingTask"))
        return Array.from({ length: workloads[values[0]] ?? 0 }, (_, index) => ({ id: index + 1 }));
      return [{ id: values[0] }];
    },
    booking: { findUnique: async ({ where }) => ({ id: where.id, roomId: 3 }) },
    room: { findFirst: async ({ where }) => where.id === 3 ? { id: 3 } : null },
    staff: { findUnique: async ({ where }) => staff[where.id] ?? null },
    staffShiftAssignment: {
      findMany: async (args) => { calls.push(["assignments", args]); return assignments; },
    },
    housekeepingTask: {
      findFirst: async (args) => { calls.push(["duplicate", args]); return duplicate; },
      count: async ({ where }) => { calls.push(["workload", where.staffId]); return workloads[where.staffId] ?? 0; },
      create: async (args) => { calls.push(["create", args]); return { id: 99, ...args.data }; },
    },
  };
}

test("standalone create owns one READ COMMITTED interactive transaction", async () => {
  const tx = txClient();
  const client = {
    $transaction: async (operation, options) => {
      assert.deepEqual(options, { isolationLevel: "ReadCommitted" });
      return operation(tx);
    },
  };
  const result = await createHousekeepingTask(client, { roomId: 3, bookingId: null, type: "CLEANING" }, now);
  assert.equal(result.id, 99);
});

test("booking-linked create locks Booking then Room before authoritative duplicate read", async () => {
  const tx = txClient();
  await createHousekeepingTaskInTransaction(tx, { roomId: 3, bookingId: 8, type: "INSPECTION" }, now);
  assert.deepEqual(tx.calls.slice(0, 3).map(([name, value]) =>
    name === "lock" ? [name, value] : [name]), [
    ["lock", "SELECT id FROM Booking WHERE id = ? FOR UPDATE"],
    ["lock", "SELECT id FROM Room WHERE id = ? FOR UPDATE"],
    ["duplicate"],
  ]);
  assert.equal(tx.calls.find(([name]) => name === "duplicate")[1].where.bookingId, 8);
});

test("room-only duplicate query intentionally covers linked and unlinked unfinished tasks", async () => {
  const tx = txClient({ duplicate: { id: 1 } });
  await assert.rejects(
    createHousekeepingTaskInTransaction(tx, { roomId: 3, bookingId: null, type: "CLEANING" }, now),
    { code: "TASK_CONFLICT" },
  );
  const where = tx.calls.find(([name]) => name === "duplicate")[1].where;
  assert.equal(Object.hasOwn(where, "bookingId"), false);
  assert.deepEqual(where.status, { in: ["PENDING", "IN_PROGRESS"] });
});

test("candidate Staff locks are ascending, then eligibility/workload are re-read", async () => {
  const assignments = [{ staffId: 20, shift }, { staffId: 5, shift }, { staffId: 20, shift }];
  const tx = txClient({ assignments, workloads: { 5: 1, 20: 0 } });
  const result = await createHousekeepingTaskInTransaction(
    tx, { roomId: 3, bookingId: null, type: "CLEANING" }, now,
  );
  const staffLocks = tx.calls.filter(([name, sql]) => name === "lock" && sql.startsWith("SELECT id FROM Staff"));
  assert.deepEqual(staffLocks.map((call) => call[2][0]), [5, 20]);
  assert.equal(tx.calls.filter(([name]) => name === "assignments").length, 1);
  assert.deepEqual(tx.calls.filter(([name, sql]) => name === "lock" && sql.includes("FROM HousekeepingTask"))
    .map((call) => call[2][0]), [5, 20]);
  assert.equal(result.staffId, 20);
});

test("explicit Staff is locked and authoritatively re-read without auto-assignment", async () => {
  const tx = txClient({ staff: { 7: { id: 7, position: "HOUSEKEEPING", user: { isActive: true } } } });
  const result = await createHousekeepingTaskInTransaction(
    tx, { roomId: 3, bookingId: null, type: "CLEANING", staffId: 7 }, now,
  );
  assert.equal(result.staffId, 7);
  assert.equal(tx.calls.some(([name, sql]) => name === "lock" && sql.includes("FROM Staff")), true);
  assert.equal(tx.calls.some(([name]) => name === "assignments"), false);
});

test("lock helper deduplicates and orders Staff IDs", async () => {
  const tx = txClient();
  assert.deepEqual(await lockHousekeepingStaffRows(tx, [9, 2, 9, 5]), [2, 5, 9]);
  assert.deepEqual(tx.calls.map((call) => call[2][0]), [2, 5, 9]);
});
