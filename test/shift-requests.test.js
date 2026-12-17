import test from "node:test";
import assert from "node:assert/strict";
import {
  cancelShiftRequest, createShiftRequest, listShiftRequests, parseShiftRequestCreate,
  respondToShiftRequest, reviewShiftRequest,
} from "../src/services/shift-request.service.js";

const time = (h) => new Date(Date.UTC(1970, 0, 1, h));
const SHIFTS = { 1: { id: 1, code: "MORNING", name: "Sáng", startTime: time(6), endTime: time(14) }, 2: { id: 2, code: "AFTERNOON", name: "Chiều", startTime: time(14), endTime: time(22) } };
const day = (ymd) => new Date(`${ymd}T00:00:00.000Z`);
const NOW = new Date("2027-01-05T03:00:00Z");

function db() {
  const state = {
    staff: [
      { id: 10, userId: 100, position: "RECEPTIONIST", user: { fullName: "An", isActive: true, type: "STAFF" } },
      { id: 11, userId: 101, position: "RECEPTIONIST", user: { fullName: "Bình", isActive: true, type: "STAFF" } },
      { id: 12, userId: 102, position: "HOUSEKEEPING", user: { fullName: "Chi", isActive: true, type: "STAFF" } },
    ],
    assignments: [
      { id: 1, staffId: 10, shiftId: 1, workDate: day("2027-01-10"), position: "RECEPTIONIST" },
      { id: 2, staffId: 11, shiftId: 2, workDate: day("2027-01-11"), position: "RECEPTIONIST" },
    ],
    requests: [],
  };
  const withShift = (row) => ({ ...row, shift: SHIFTS[row.shiftId] });
  const include = (row) => ({ ...row, requester: state.staff.find((s) => s.id === row.requesterId), targetStaff: state.staff.find((s) => s.id === row.targetStaffId) ?? null });
  const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some((part) => matches(row, part));
    if (key === "id" && value?.not) return row.id !== value.not;
    if (key === "id" && value?.in) return value.in.includes(row.id);
    if (key === "status" && value?.in) return value.in.includes(row.status);
    if (key === "user") return true;
    if (value instanceof Date) return +row[key] === +value;
    return row[key] === value;
  });
  const client = {
    state,
    staff: { findFirst: async ({ where }) => state.staff.find((s) => (where.userId == null || s.userId === where.userId) && (where.id == null || s.id === where.id)) ?? null },
    shift: {
      findUnique: async ({ where }) => SHIFTS[where.id] ?? null,
      findMany: async ({ where }) => where.id.in.map((id) => SHIFTS[id]),
    },
    staffShiftAssignment: {
      findUnique: async ({ where }) => { const row = state.assignments.find((a) => a.id === where.id); return row ? withShift(row) : null; },
      findMany: async ({ where }) => state.assignments.filter((a) => matches(a, where)).map(withShift),
      create: async ({ data }) => { const row = { id: state.assignments.length + 1, ...data }; state.assignments.push(row); return row; },
      update: async ({ where, data }) => { const row = state.assignments.find((a) => a.id === where.id); Object.assign(row, data); return row; },
    },
    shiftRequest: {
      findFirst: async ({ where }) => state.requests.find((r) => matches(r, where)) ?? null,
      findMany: async ({ where }) => state.requests.filter((r) => matches(r, where)).map(include),
      findUnique: async ({ where }) => { const row = state.requests.find((r) => r.id === where.id); return row ? include(row) : null; },
      create: async ({ data }) => { const row = { id: state.requests.length + 1, status: "PENDING", createdAt: NOW, ...data }; state.requests.push(row); return include(row); },
      update: async ({ where, data }) => { const row = state.requests.find((r) => r.id === where.id); Object.assign(row, data); return include(row); },
    },
    $queryRaw: async () => [{ id: 1 }],
  };
  client.$transaction = async (fn) => fn(client);
  return client;
}

test("parse rejects unknown types and requires ids", () => {
  assert.throws(() => parseShiftRequestCreate({ type: "X" }), /REGISTER or SWAP/);
  assert.throws(() => parseShiftRequestCreate({ type: "SWAP", assignmentId: 1 }), /targetStaffId/);
  assert.equal(parseShiftRequestCreate({ type: "REGISTER", shiftId: 1, workDate: "2027-01-12" }).workDate.toISOString(), "2027-01-12T00:00:00.000Z");
});

test("register: past days and overlapping shifts are refused, approval creates the assignment", async () => {
  const client = db();
  await assert.rejects(createShiftRequest(client, { userId: 100, now: NOW, input: parseShiftRequestCreate({ type: "REGISTER", shiftId: 2, workDate: "2027-01-01" }) }), /ngày đã qua/);
  await assert.rejects(createShiftRequest(client, { userId: 100, now: NOW, input: parseShiftRequestCreate({ type: "REGISTER", shiftId: 1, workDate: "2027-01-10" }) }), /đã có ca này/);
  const created = await createShiftRequest(client, { userId: 100, now: NOW, input: parseShiftRequestCreate({ type: "REGISTER", shiftId: 2, workDate: "2027-01-10" }) });
  assert.equal(created.status, "PENDING");
  assert.equal(created.shift.code, "AFTERNOON");
  const reviewed = await reviewShiftRequest(client, { id: created.id, reviewerId: 1, approve: true, now: NOW });
  assert.equal(reviewed.status, "APPROVED");
  assert.ok(client.state.assignments.some((a) => a.staffId === 10 && a.shiftId === 2 && a.workDate.toISOString().startsWith("2027-01-10")));
});

test("swap: same position only, colleague must accept before the manager approves, then shifts are exchanged", async () => {
  const client = db();
  await assert.rejects(createShiftRequest(client, { userId: 100, now: NOW, input: { type: "SWAP", assignmentId: 1, targetStaffId: 12, targetAssignmentId: null, note: null } }), /cùng vị trí/);
  const swap = await createShiftRequest(client, { userId: 100, now: NOW, input: { type: "SWAP", assignmentId: 1, targetStaffId: 11, targetAssignmentId: 2, note: "Việc gia đình" } });
  await assert.rejects(reviewShiftRequest(client, { id: swap.id, approve: true, now: NOW }), /chưa đồng ý/);
  await assert.rejects(respondToShiftRequest(client, { id: swap.id, userId: 100, accept: true }), /not found/);
  assert.equal((await respondToShiftRequest(client, { id: swap.id, userId: 101, accept: true })).status, "ACCEPTED");
  assert.equal((await reviewShiftRequest(client, { id: swap.id, reviewerId: 1, approve: true, now: NOW })).status, "APPROVED");
  assert.equal(client.state.assignments.find((a) => a.id === 1).staffId, 11);
  assert.equal(client.state.assignments.find((a) => a.id === 2).staffId, 10);
});

test("requester can cancel; staff only see their own requests, managers see all", async () => {
  const client = db();
  const swap = await createShiftRequest(client, { userId: 100, now: NOW, input: { type: "SWAP", assignmentId: 1, targetStaffId: 11, targetAssignmentId: null, note: null } });
  assert.equal((await listShiftRequests(client, { user: { id: 101, roleName: "RECEPTIONIST" } })).length, 1);
  assert.equal((await listShiftRequests(client, { user: { id: 102, roleName: "HOUSEKEEPING" } })).length, 0);
  assert.equal((await listShiftRequests(client, { user: { id: 1, roleName: "MANAGER" } })).length, 1);
  await assert.rejects(cancelShiftRequest(client, { id: swap.id, userId: 101 }), /not found/);
  assert.equal((await cancelShiftRequest(client, { id: swap.id, userId: 100 })).status, "CANCELLED");
  await assert.rejects(respondToShiftRequest(client, { id: swap.id, userId: 101, accept: true }), /không còn chờ/);
});

test("swap colleagues: same position only, with their upcoming assignments", async () => {
  const { listSwapColleagues } = await import("../src/services/shift-request.service.js");
  let args;
  const client = {
    staff: {
      findFirst: async () => ({ id: 10, position: "RECEPTIONIST" }),
      findMany: async (query) => { args = query; return [{ id: 11, position: "RECEPTIONIST", user: { fullName: "Bình" }, shiftAssignments: [{ id: 2, workDate: new Date("2027-01-11T00:00:00Z"), shift: { id: 2, code: "AFTERNOON", name: "Chiều", startTime: new Date(Date.UTC(1970, 0, 1, 14)), endTime: new Date(Date.UTC(1970, 0, 1, 22)) } }] }]; },
    },
  };
  const rows = await listSwapColleagues(client, { userId: 100, now: new Date("2027-01-05T03:00:00Z") });
  assert.equal(args.where.position, "RECEPTIONIST");
  assert.deepEqual(args.where.id, { not: 10 });
  assert.equal(rows[0].fullName, "Bình");
  assert.equal(rows[0].assignments[0].shift.startTime, "14:00:00");
});
