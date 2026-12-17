import assert from "node:assert/strict";
import test from "node:test";
import { autoAssignHousekeepingTasks } from "../src/services/housekeeping.service.js";

function client({ staff = [7, 8], tasks, load = {} }) {
  const updates = [];
  const tx = {
    $queryRaw: async () => [],
    staffShiftAssignment: {
      findMany: async () => staff.map((staffId) => ({ staffId, shift: { startTime: new Date("1970-01-01T00:00:00Z"), endTime: new Date("1970-01-01T23:59:59Z") } })),
    },
    housekeepingTask: {
      findMany: async () => tasks,
      count: async ({ where }) => load[where.staffId] ?? 0,
      update: async ({ where, data }) => updates.push([where.id, data.staffId]),
    },
    staff: { findMany: async ({ where }) => where.id.in.map((id) => ({ id, user: { fullName: `NV ${id}` } })) },
  };
  return { updates, client: { $transaction: (fn) => fn(tx) } };
}

test("spreads tasks to the least busy staff, inspections first", async () => {
  const { client: c, updates } = client({
    load: { 7: 2, 8: 0 },
    tasks: [
      { id: 1, type: "CLEANING", room: { floor: 3 } },
      { id: 2, type: "INSPECTION", room: { floor: 5 } },
      { id: 3, type: "CLEANING", room: { floor: 5 } },
    ],
  });
  const result = await autoAssignHousekeepingTasks(c, new Date("2026-12-17T03:00:00Z"));
  assert.equal(result.assigned, 3);
  assert.deepEqual(updates[0], [2, 8]);
  assert.equal(updates.length, 3);
  assert.deepEqual(result.byStaff.reduce((sum, row) => sum + row.count, 0), 3);
});

test("nothing happens without staff on shift", async () => {
  const { client: c, updates } = client({ staff: [], tasks: [{ id: 1, type: "CLEANING", room: { floor: 1 } }] });
  const result = await autoAssignHousekeepingTasks(c);
  assert.deepEqual([result.assigned, result.unassigned, updates.length], [0, 1, 0]);
});
