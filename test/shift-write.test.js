import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { staffShiftsRouter } from "../src/routes/shift.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";
import {
  createShiftAssignment,
  deleteShiftAssignment,
  parseShiftAssignmentCreate,
  parseShiftAssignmentId,
  ShiftAssignmentError,
} from "../src/services/shift.service.js";

const route = (router, method, path) => router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);
const shiftSummary = { id: 2, code: "AFTERNOON", name: "Afternoon", startTime: new Date("1970-01-01T14:00:00Z"), endTime: new Date("1970-01-01T22:00:00Z") };

function createDb({ staff = { id: 7, position: "HOUSEKEEPING", isAdmin: false, user: { id: 17, type: "STAFF", isActive: true } }, shift = { id: 2, startTime: shiftSummary.startTime, endTime: shiftSummary.endTime }, duplicate = null, assignments = [], createError = null } = {}) {
  const calls = { created: null };
  const tx = {
    $queryRaw: async () => [{ id: staff?.id ?? 7 }],
    staff: { findUnique: async () => staff },
    shift: { findUnique: async () => shift },
    staffShiftAssignment: {
      findUnique: async () => duplicate,
      findMany: async () => assignments,
      create: async ({ data }) => {
        calls.created = data;
        if (createError) throw createError;
        return { id: 31, ...data, shift: shiftSummary };
      },
    },
  };
  return { calls, db: { $transaction: async (callback) => callback(tx) } };
}

test("canonical ShiftAssignment write routes use permission middleware", () => {
  const canonicalCreate = route(staffShiftsRouter, "post", "/");
  const canonicalDelete = route(staffShiftsRouter, "delete", "/:assignmentId");
  assert.equal(canonicalCreate.route.stack[1].handle.requiredPermission, "SHIFT_CREATE");
  assert.equal(canonicalDelete.route.stack[1].handle.requiredPermission, "SHIFT_DELETE");
  assert.ok(staffShiftsRouter.stack.indexOf(route(staffShiftsRouter, "get", "/definitions")) < staffShiftsRouter.stack.indexOf(canonicalDelete));
});

test("create body accepts only positive IDs and a strict real YYYY-MM-DD", () => {
  const valid = parseShiftAssignmentCreate({ staffId: 7, shiftId: 2, workDate: "2026-09-05" });
  assert.equal(valid.workDate.toISOString(), "2026-09-05T00:00:00.000Z");
  for (const body of [
    null, {}, { staffId: "7", shiftId: 2, workDate: "2026-09-05" },
    { staffId: 7, shiftId: 0, workDate: "2026-09-05" },
    ...["", null, "2026-9-5", "2026/09/05", "05-09-2026", "2026-02-30", "2026-09-05T00:00:00.000Z"]
      .map((workDate) => ({ staffId: 7, shiftId: 2, workDate })),
    { staffId: 7, shiftId: 2, workDate: "2026-09-05", position: "HOUSEKEEPING" },
  ]) assert.throws(() => parseShiftAssignmentCreate(body), ShiftAssignmentError);
  assert.equal(parseShiftAssignmentId("9"), 9);
  for (const id of ["", "1.5", "abc", 0, -1]) assert.throws(() => parseShiftAssignmentId(id));
});

test("create derives position from Staff and returns a safe date-stable presenter", async () => {
  const { db, calls } = createDb();
  const input = parseShiftAssignmentCreate({ staffId: 7, shiftId: 2, workDate: "2026-09-05" });
  const result = await createShiftAssignment(input, db);
  assert.equal(calls.created.position, "HOUSEKEEPING");
  assert.deepEqual(result, {
    id: 31, staffId: 7, workDate: "2026-09-05", position: "HOUSEKEEPING",
    shift: { id: 2, code: "AFTERNOON", name: "Afternoon", startTime: "14:00:00", endTime: "22:00:00" },
  });
  assert.doesNotMatch(JSON.stringify(result), /user|isAdmin|createdAt|updatedAt/i);
});

test("Staff/User and Shift eligibility failures are clean domain errors", async () => {
  const cases = [
    [{ staff: null }, 404],
    [{ staff: { id: 7, position: "MANAGER", user: null } }, 400],
    [{ staff: { id: 7, position: "MANAGER", user: { type: "CUSTOMER", isActive: true } } }, 400],
    [{ staff: { id: 7, position: "RECEPTION", user: { type: "STAFF", isActive: false } } }, 400],
    [{ shift: null }, 404],
  ];
  for (const [options, status] of cases) {
    await assert.rejects(createShiftAssignment({ staffId: 7, shiftId: 2, workDate: new Date("2026-09-05T00:00:00Z") }, createDb(options).db),
      (error) => error instanceof ShiftAssignmentError && error.status === status);
  }
});

test("exact duplicate precheck and database race both map to 409", async () => {
  const input = { staffId: 7, shiftId: 2, workDate: new Date("2026-09-05T00:00:00Z") };
  await assert.rejects(createShiftAssignment(input, createDb({ assignments: [{ shiftId: 2, shift: { id: 2, startTime: shiftSummary.startTime, endTime: shiftSummary.endTime } }] }).db), (error) => error.status === 409);
  const conflict = new Error("unique"); conflict.code = "P2002";
  await assert.rejects(createShiftAssignment(input, createDb({ createError: conflict }).db),
    (error) => error instanceof ShiftAssignmentError && error.status === 409 && !error.message.includes("P2002"));
});

test("different Staff, Shift, or date remains outside exact-duplicate rejection", async () => {
  for (const input of [
    { staffId: 8, shiftId: 2, workDate: new Date("2026-09-05T00:00:00Z") },
    { staffId: 7, shiftId: 3, workDate: new Date("2026-09-05T00:00:00Z") },
    { staffId: 7, shiftId: 2, workDate: new Date("2026-09-06T00:00:00Z") },
  ]) assert.ok(await createShiftAssignment(input, createDb({ shift: { id: input.shiftId, startTime: shiftSummary.startTime, endTime: shiftSummary.endTime } }).db));
});

test("delete removes only the assignment and maps missing/raced deletion to 404", async () => {
  let deleted = null;
  const tx = { $queryRaw: async () => [{ id: 7 }], staffShiftAssignment: { findUnique: async () => ({ id: 9, staffId: 7 }), delete: async ({ where }) => { deleted = where.id; } } };
  const db = { staffShiftAssignment: { findUnique: async () => ({ id: 9, staffId: 7 }) }, $transaction: async (callback) => callback(tx) };
  await deleteShiftAssignment(9, db);
  assert.equal(deleted, 9);
  await assert.rejects(deleteShiftAssignment(10, { staffShiftAssignment: { findUnique: async () => null } }), (error) => error.status === 404);
  const gone = new Error("gone"); gone.code = "P2025";
  const goneTx = { $queryRaw: async () => [{ id: 7 }], staffShiftAssignment: { findUnique: async () => ({ id: 11, staffId: 7 }), delete: async () => { throw gone; } } };
  await assert.rejects(deleteShiftAssignment(11, { staffShiftAssignment: { findUnique: async () => ({ id: 11, staffId: 7 }) }, $transaction: async (callback) => callback(goneTx) }),
    (error) => error.status === 404);
});

test("Swagger exposes canonical writes, no admin aliases, and no definition mutation", () => {
  assert.ok(swaggerSpec.paths["/api/staff/shifts"].post);
  assert.ok(swaggerSpec.paths["/api/staff/shifts/{assignmentId}"].delete);
  assert.equal(swaggerSpec.paths["/api/admin/shifts"], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/shifts/{id}"], undefined);
  assert.equal(swaggerSpec.components.schemas.ShiftCreateRequest.properties.position, undefined);
  assert.equal(swaggerSpec.paths["/api/staff/shifts/definitions"].post, undefined);
});

test("Shift list responses use top-level pagination and controllers stay centralized", async () => {
  const source = await readFile(new URL("../src/controllers/shift.controller.js", import.meta.url), "utf8");
  assert.match(source, /buildOffsetMeta\(\{ page: input\.page, limit: input\.limit, total, pageBase: 0 \}\)/);
  assert.doesNotMatch(source, /success\(res,\s*\{\s*items:/s);
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json/);
});
