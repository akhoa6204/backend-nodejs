import assert from "node:assert/strict";
import test from "node:test";
import {
  buildShiftInterval,
  createShiftAssignment,
  shiftIntervalsOverlap,
  ShiftAssignmentError,
  validateShiftAssignmentOverlap,
} from "../src/services/shift.service.js";

const date = (value) => new Date(`${value}T00:00:00.000Z`);
const time = (value) => new Date(`1970-01-01T${value}.000Z`);
const shift = (id, start, end) => ({ id, startTime: time(start), endTime: time(end) });
const assignment = (value) => ({ shiftId: value.id, shift: value });

test("interval builder uses LocalDate plus TIME components across calendar boundaries", () => {
  const overnight = shift(1, "22:00:00", "06:00:00");
  assert.deepEqual(buildShiftInterval(date("2026-01-31"), overnight), {
    start: new Date("2026-01-31T22:00:00.000Z"), end: new Date("2026-02-01T06:00:00.000Z"),
  });
  assert.equal(buildShiftInterval(date("2026-12-31"), overnight).end.toISOString(), "2027-01-01T06:00:00.000Z");
  assert.equal(buildShiftInterval(date("2028-02-29"), overnight).end.toISOString(), "2028-03-01T06:00:00.000Z");
});

test("strict overlap detects partial intersections and both containment directions", () => {
  const workDate = date("2026-09-05");
  assert.equal(shiftIntervalsOverlap(workDate, shift(1, "08:00:00", "16:00:00"), shift(2, "12:00:00", "20:00:00")), true);
  assert.equal(shiftIntervalsOverlap(workDate, shift(1, "08:00:00", "20:00:00"), shift(2, "10:00:00", "12:00:00")), true);
  assert.equal(shiftIntervalsOverlap(workDate, shift(1, "10:00:00", "12:00:00"), shift(2, "08:00:00", "20:00:00")), true);
  assert.equal(shiftIntervalsOverlap(workDate, shift(1, "08:00:00", "16:00:00"), shift(2, "08:00:00", "16:00:00")), true);
});

test("strict boundaries allow daytime and overnight adjacency in both directions", () => {
  const workDate = date("2026-09-05");
  assert.equal(shiftIntervalsOverlap(workDate, shift(1, "08:00:00", "16:00:00"), shift(2, "16:00:00", "22:00:00")), false);
  assert.equal(shiftIntervalsOverlap(workDate, shift(2, "16:00:00", "22:00:00"), shift(1, "08:00:00", "16:00:00")), false);
  assert.equal(shiftIntervalsOverlap(workDate, shift(2, "16:00:00", "22:00:00"), shift(3, "22:00:00", "06:00:00")), false);
});

test("overnight intervals overlap later same-workDate intervals using Java anchoring", () => {
  const workDate = date("2026-09-05");
  assert.equal(shiftIntervalsOverlap(workDate, shift(1, "22:00:00", "06:00:00"), shift(2, "23:00:00", "02:00:00")), true);
  assert.equal(shiftIntervalsOverlap(workDate, shift(1, "22:00:00", "06:00:00"), shift(2, "23:30:00", "23:45:00")), true);
  // Java compares only assignments sharing workDate; an early-day interval is anchored before 22:00.
  assert.equal(shiftIntervalsOverlap(workDate, shift(1, "22:00:00", "06:00:00"), shift(2, "01:00:00", "05:00:00")), false);
});

test("equal start/end is a Java-compatible 24-hour interval", () => {
  const workDate = date("2026-09-05");
  const fullDay = buildShiftInterval(workDate, shift(1, "08:00:00", "08:00:00"));
  assert.equal(fullDay.end.getTime() - fullDay.start.getTime(), 24 * 60 * 60 * 1000);
  assert.equal(shiftIntervalsOverlap(workDate, shift(1, "08:00:00", "08:00:00"), shift(2, "10:00:00", "12:00:00")), true);
});

test("shared validator is Staff/date-scoped and ignores exact same Shift for duplicate precedence", () => {
  const workDate = date("2026-09-05");
  const candidate = shift(2, "12:00:00", "20:00:00");
  assert.throws(() => validateShiftAssignmentOverlap({
    workDate, shift: candidate, existingAssignments: [assignment(shift(1, "08:00:00", "16:00:00"))],
  }), (error) => error instanceof ShiftAssignmentError && error.status === 409 && /overlaps/.test(error.message));
  assert.doesNotThrow(() => validateShiftAssignmentOverlap({
    workDate, shift: candidate, existingAssignments: [assignment(candidate)],
  }));
});

test("create domain queries only same Staff/workDate and rejects different-Shift overlap", async () => {
  const workDate = date("2026-09-05");
  const candidate = shift(2, "12:00:00", "20:00:00");
  let rangeWhere;
  const tx = {
    $queryRaw: async () => [{ id: 7 }],
    staff: { findUnique: async () => ({ id: 7, position: "HOUSEKEEPING", user: { type: "STAFF", isActive: true } }) },
    shift: { findUnique: async () => candidate },
    staffShiftAssignment: {
      findUnique: async () => null,
      findMany: async ({ where }) => { rangeWhere = where; return [assignment(shift(1, "08:00:00", "16:00:00"))]; },
      create: async () => assert.fail("overlap must prevent create"),
    },
  };
  await assert.rejects(createShiftAssignment({ staffId: 7, shiftId: 2, workDate }, { $transaction: async (callback) => callback(tx) }),
    (error) => error.status === 409 && /overlaps/.test(error.message));
  assert.deepEqual(rangeWhere, { staffId: 7, workDate });
});
