import assert from "node:assert/strict";
import test from "node:test";
import { lockShiftStaffIds } from "../src/services/shift.service.js";

test("Staff locking deduplicates and sorts IDs before parameterized FOR UPDATE", async () => {
  const calls = [];
  const tx = { $queryRaw: async (strings, ...values) => { calls.push({ sql: strings.join("?"), values }); return [{ id: values[0] }]; } };
  assert.deepEqual(await lockShiftStaffIds(tx, [5, 2, 5, 3]), [2, 3, 5]);
  assert.deepEqual(calls.map((call) => call.values[0]), [2, 3, 5]);
  for (const call of calls) assert.equal(call.sql, "SELECT id FROM Staff WHERE id = ? FOR UPDATE");
});

test("missing Staff lock authority fails closed", async () => {
  await assert.rejects(lockShiftStaffIds({ $queryRaw: async () => [] }, [9]),
    (error) => error.status === 404 && /Staff not found/.test(error.message));
});
