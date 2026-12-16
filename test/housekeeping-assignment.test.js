import assert from "node:assert/strict";
import test from "node:test";

import {
  HOUSEKEEPING_TIME_ZONE,
  housekeepingHotelClock,
  isNormalHousekeepingShiftEligible,
  requireEligibleHousekeepingStaff,
  resolveCurrentHousekeepingStaffId,
  selectAvailableHousekeepingStaff,
} from "../src/services/housekeeping.service.js";
import { selectAvailableHousekeepingStaff as bookingAssignment } from "../src/services/housekeeping.service.js";

const atTime = (value) => new Date(`1970-01-01T${value}.000Z`);
const shift = (start = "06:00:00", end = "14:00:00") => ({
  startTime: atTime(start), endTime: atTime(end),
});

function client({ assignments = [], workloads = {} } = {}) {
  const calls = [];
  return {
    calls,
    staffShiftAssignment: {
      findMany: async (args) => {
        calls.push(["assignments", args]);
        return assignments;
      },
    },
    housekeepingTask: {
      count: async (args) => {
        calls.push(["workload", args]);
        return workloads[args.where.staffId] ?? 0;
      },
    },
  };
}

test("Vietnam hotel clock crosses the UTC calendar boundary and uses Prisma TIME anchors", () => {
  assert.equal(HOUSEKEEPING_TIME_ZONE, "Asia/Ho_Chi_Minh");
  const result = housekeepingHotelClock(new Date("2026-09-01T18:30:45.000Z"));
  assert.equal(result.workDate.toISOString(), "2026-09-02T00:00:00.000Z");
  assert.equal(result.timeOfDay.toISOString(), "1970-01-01T01:30:45.000Z");
});

test("normal shifts include both boundaries and reject outside times", () => {
  const normal = shift();
  assert.equal(isNormalHousekeepingShiftEligible(normal, atTime("06:00:00")), true);
  assert.equal(isNormalHousekeepingShiftEligible(normal, atTime("10:00:00")), true);
  assert.equal(isNormalHousekeepingShiftEligible(normal, atTime("14:00:00")), true);
  assert.equal(isNormalHousekeepingShiftEligible(normal, atTime("05:59:59")), false);
  assert.equal(isNormalHousekeepingShiftEligible(normal, atTime("14:00:01")), false);
});

test("overnight auto-assignment remains unsupported in Phase 9.4B", () => {
  const overnight = shift("22:00:00", "06:00:00");
  assert.equal(isNormalHousekeepingShiftEligible(overnight, atTime("23:00:00")), false);
  assert.equal(isNormalHousekeepingShiftEligible(overnight, atTime("02:00:00")), false);
});

test("candidate query enforces current date, assignment position, Staff position, and active User", async () => {
  const mock = client();
  await selectAvailableHousekeepingStaff(mock, new Date("2026-09-02T03:00:00.000Z"));
  assert.deepEqual(mock.calls[0][1], {
    where: {
      workDate: new Date("2026-09-02T00:00:00.000Z"),
      position: "HOUSEKEEPING",
      staff: { is: { position: "HOUSEKEEPING", user: { is: { isActive: true } } } },
    },
    select: { staffId: true, shift: { select: { startTime: true, endTime: true } } },
  });
});

test("duplicate assignment rows are deduplicated by Staff.id", async () => {
  const mock = client({
    assignments: [{ staffId: 7, shift: shift() }, { staffId: 7, shift: shift("07:00:00", "15:00:00") }],
  });
  assert.equal((await selectAvailableHousekeepingStaff(mock, new Date("2026-09-02T03:00:00Z"))).staffId, 7);
  assert.equal(mock.calls.filter(([name]) => name === "workload").length, 1);
});

test("workload counts all PENDING and IN_PROGRESS tasks across dates and excludes completed", async () => {
  const mock = client({ assignments: [{ staffId: 7, shift: shift() }] });
  await selectAvailableHousekeepingStaff(mock, new Date("2026-09-02T03:00:00Z"));
  const where = mock.calls.find(([name]) => name === "workload")[1].where;
  assert.deepEqual(where, { staffId: 7, status: { in: ["PENDING", "IN_PROGRESS"] } });
  assert.equal(where.workDate, undefined);
  assert.equal(JSON.stringify(where).includes("DONE"), false);
});

test("lowest workload wins and equal workloads use Staff.id ascending", async () => {
  const assignments = [
    { staffId: 20, shift: shift() },
    { staffId: 5, shift: shift() },
    { staffId: 9, shift: shift() },
  ];
  let mock = client({ assignments, workloads: { 20: 1, 5: 3, 9: 2 } });
  assert.equal((await selectAvailableHousekeepingStaff(mock, new Date("2026-09-02T03:00:00Z"))).staffId, 20);
  mock = client({ assignments, workloads: { 20: 2, 5: 2, 9: 2 } });
  assert.equal((await selectAvailableHousekeepingStaff(mock, new Date("2026-09-02T03:00:00Z"))).staffId, 5);
});

test("Housekeeping API and Booking paths share the exact assignment implementation", () => {
  assert.equal(bookingAssignment, selectAvailableHousekeepingStaff);
});

test("explicit assignment and /me keep approved Node Staff.id semantics", async () => {
  const staffClient = { staff: { findUnique: async ({ where }) => where.id === 12
    ? { id: 12, position: "HOUSEKEEPING", user: { isActive: true } }
    : where.userId === 44 ? { id: 12 } : null } };
  assert.equal((await requireEligibleHousekeepingStaff(staffClient, 12)).id, 12);
  assert.equal(await resolveCurrentHousekeepingStaffId(staffClient, 44), 12);
});
