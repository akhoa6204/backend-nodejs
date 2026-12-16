import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { staffShiftsRouter } from "../src/routes/shift.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";
import { canonicalStaffPosition, internalStaffPosition } from "../src/constants/shift.constants.js";
import {
  compareScheduleStaff,
  formatShiftDate,
  formatShiftTime,
  presentShiftDefinition,
  presentStaffSchedule,
} from "../src/presenters/shift.presenter.js";
import { parseShiftDateRange, parseShiftScheduleQuery } from "../src/validators/shift.validator.js";
import { buildOffsetMeta } from "../src/utils/pagination.js";

const route = (router, method, path) => router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);

test("canonical Shift read routes are registered with exact RBAC", () => {
  const global = route(staffShiftsRouter, "get", "/");
  const mine = route(staffShiftsRouter, "get", "/me");
  const definitions = route(staffShiftsRouter, "get", "/definitions");
  assert.ok(global && mine && definitions);
  assert.deepEqual(global.route.stack[1].handle.requiredRoles, ["ADMIN", "MANAGER"]);
  assert.equal(mine.route.stack[1].handle.requiredPermission, "SHIFT_READ");
  assert.equal(definitions.route.stack[1].handle.requiredPermission, "SHIFT_READ");
  assert.ok(staffShiftsRouter.stack.indexOf(mine) < staffShiftsRouter.stack.indexOf(global));
});

test("global query uses strict dates and Java zero-based pagination defaults", () => {
  const value = parseShiftScheduleQuery({ startDate: "2026-09-01", endDate: "2026-09-30" });
  assert.equal(value.page, 0);
  assert.equal(value.limit, 20);
  assert.equal(value.skip, 0);
  assert.equal(value.sortField, "name");
  assert.equal(value.sortDirection, "asc");
  for (const query of [
    {},
    { startDate: "2026-02-30", endDate: "2026-03-01" },
    { startDate: "2026-9-1", endDate: "2026-09-02" },
    { startDate: "09/01/2026", endDate: "2026-09-02" },
    { startDate: "2026-09-02", endDate: "2026-09-01" },
    { startDate: "2026-09-01", endDate: "2026-09-02", page: -1 },
    { startDate: "2026-09-01", endDate: "2026-09-02", page: "1.5" },
    { startDate: "2026-09-01", endDate: "2026-09-02", limit: 0 },
    { startDate: "2026-09-01", endDate: "2026-09-02", limit: 101 },
    { startDate: "2026-09-01", endDate: "2026-09-02", sort: "id,asc" },
    { startDate: "2026-09-01", endDate: "2026-09-02", sort: "name,sideways" },
    { startDate: "2026-09-01", endDate: "2026-09-02", position: "RECEPTION" },
  ]) assert.throws(() => parseShiftScheduleQuery(query));
  assert.equal(parseShiftScheduleQuery({ startDate: "2026-09-01", endDate: "2026-09-02", limit: 100 }).limit, 100);
  assert.deepEqual(buildOffsetMeta({ page: 0, limit: 20, total: 0, pageBase: 0 }), {
    page: 0, limit: 20, total: 0, totalPages: 0, hasPrev: false, hasNext: false,
  });
  assert.equal(buildOffsetMeta({ page: 1, limit: 20, total: 45, pageBase: 0 }).hasPrev, true);
});

test("own schedule date range is strict and has no pagination contract", () => {
  const range = parseShiftDateRange({ startDate: "2026-09-05", endDate: "2026-09-05", staffId: 999 });
  assert.equal(formatShiftDate(range.startDate), "2026-09-05");
  assert.deepEqual(Object.keys(range).sort(), ["endDate", "startDate"]);
});

test("position mapping exposes Java roles while retaining Node Staff architecture", () => {
  assert.equal(canonicalStaffPosition({ isAdmin: true, position: "MANAGER" }), "ADMIN");
  assert.equal(canonicalStaffPosition({ isAdmin: false, position: "RECEPTION" }), "RECEPTIONIST");
  assert.equal(canonicalStaffPosition({ isAdmin: false, position: "HOUSEKEEPING" }), "HOUSEKEEPING");
  assert.equal(internalStaffPosition("RECEPTIONIST"), "RECEPTION");
  assert.equal(internalStaffPosition("MANAGER"), "MANAGER");
});

const staff = (id, fullName, email, position = "MANAGER", isAdmin = false) => ({
  id, position, isAdmin, user: { id: id + 100, fullName, email, phone: null, isActive: true },
});

test("sorting supports only Java fields/directions and always uses Staff.id ascending as tie-break", () => {
  const values = [staff(8, "B", "z@example.com"), staff(3, "A", "z@example.com"), staff(2, "A", "a@example.com")];
  assert.deepEqual([...values].sort(compareScheduleStaff({ sortField: "name", sortDirection: "asc" })).map((s) => s.id), [2, 3, 8]);
  assert.deepEqual([...values].sort(compareScheduleStaff({ sortField: "email", sortDirection: "desc" })).map((s) => s.id), [3, 8, 2]);
});

test("definition and schedule presenters emit date/time semantics and safe fields only", () => {
  const shift = { id: 1, code: "MORNING", name: "Ca sáng", startTime: new Date("1970-01-01T06:00:00Z"), endTime: new Date("1970-01-01T14:00:00Z"), assignments: ["secret"], createdAt: new Date() };
  assert.deepEqual(presentShiftDefinition(shift), { id: 1, code: "MORNING", name: "Ca sáng", startTime: "06:00:00", endTime: "14:00:00" });
  const result = presentStaffSchedule(staff(4, "Staff", "staff@example.com", "RECEPTION"), [{ id: 9, staffId: 4, workDate: new Date("2026-09-05T00:00:00Z"), position: "RECEPTION", shift }]);
  assert.equal(result.staff.id, 4);
  assert.equal(result.staff.position, "RECEPTIONIST");
  assert.equal(result.assignments[0].workDate, "2026-09-05");
  assert.equal(result.assignments[0].shift.startTime, "06:00:00");
  assert.doesNotMatch(JSON.stringify(result), /1970-|createdAt|secret/);
});

test("Swagger documents canonical reads, zero-based pagination, and no admin aliases", () => {
  for (const path of ["/api/staff/shifts", "/api/staff/shifts/me", "/api/staff/shifts/definitions"]) assert.ok(swaggerSpec.paths[path]?.get);
  assert.equal(swaggerSpec.paths["/api/admin/shifts"], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/shifts/definitions"], undefined);
  const parameters = swaggerSpec.paths["/api/staff/shifts"].get.parameters;
  assert.equal(parameters.find((item) => item.name === "page").schema.default, 0);
  assert.equal(parameters.find((item) => item.name === "limit").schema.maximum, 100);
  assert.equal(swaggerSpec.components.schemas.ShiftAssignment.properties.workDate.format, "date");
  assert.match(swaggerSpec.components.schemas.ShiftDefinition.properties.startTime.pattern, /d\{2\}/);
});

test("Shift controllers use centralized responses and do not expose permissive Date parsing in read paths", async () => {
  const source = await readFile(new URL("../src/controllers/shift.controller.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json/);
  assert.match(source, /parseShiftScheduleQuery\(req\.query\)/);
  assert.match(source, /parseShiftDateRange\(req\.query\)/);
});
