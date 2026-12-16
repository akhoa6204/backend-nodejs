import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { staffShiftsRouter } from "../src/routes/shift.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";
import {
  confirmShiftImport,
  parseImportDate,
  parseImportRequest,
  parseShiftWorkbook,
  ShiftImportError,
  validateShiftImportRows,
} from "../src/services/shift-import.service.js";

const time = (value) => new Date(`1970-01-01T${value}.000Z`);
const staff = { id: 7, position: "HOUSEKEEPING", isAdmin: false,
  user: { id: 17, fullName: "Ngoc", email: "Ngoc@Example.com", phone: null, type: "STAFF", isActive: true } };
const shifts = [
  { id: 1, code: "MORNING", name: "Morning", startTime: time("06:00:00"), endTime: time("14:00:00") },
  { id: 2, code: "OVERLAP", name: "Overlap", startTime: time("10:00:00"), endTime: time("18:00:00") },
  { id: 3, code: "AFTERNOON", name: "Afternoon", startTime: time("14:00:00"), endTime: time("22:00:00") },
  { id: 4, code: "NIGHT", name: "Night", startTime: time("22:00:00"), endTime: time("06:00:00") },
];
const row = (shiftCode = "MORNING", workDate = "2026-08-11", email = "ngoc@example.com", rowNumber = 2) => ({ rowNumber, email, workDate, shiftCode });

function db({ staffs = [staff], shiftRows = shifts, existing = [], createError = null } = {}) {
  const state = { created: null, queries: 0 };
  const tx = {
    $queryRaw: async () => [{ id: 7 }],
    staff: { findMany: async () => staffs }, shift: { findMany: async () => shiftRows },
    staffShiftAssignment: {
      findMany: async () => { state.queries += 1; return existing; },
      createMany: async ({ data }) => { if (createError) throw createError; state.created = data; },
    },
  };
  return { state, tx, client: { ...tx, $transaction: async (callback) => callback(tx) } };
}

test("Java import dates accept ISO and d/M/yyyy only", () => {
  assert.equal(parseImportDate("2026-08-11").toISOString().slice(0, 10), "2026-08-11");
  assert.equal(parseImportDate("1/8/2026").toISOString().slice(0, 10), "2026-08-01");
  for (const value of ["", "31-08-2026", "2026-02-30", "2026-8-1", "08/01/26"])
    assert.equal(parseImportDate(value), null);
});

test("XLSX first-sheet parser uses trimmed case-insensitive canonical headers and does not mutate DB", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Schedule");
  sheet.addRow([" Email ", "WORK DATE", "Shift Code"]);
  sheet.addRow(["ngoc@example.com", new Date("2026-08-11T00:00:00Z"), "morning"]);
  sheet.addRow(["", "", ""]);
  const buffer = await workbook.xlsx.writeBuffer();
  const rows = await parseShiftWorkbook({ originalname: "schedule.XLSX", buffer: Buffer.from(buffer) });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], { rowNumber: 2, email: "ngoc@example.com", workDate: "2026-08-11", shiftCode: "morning",
    originalEmail: "ngoc@example.com", originalWorkDate: "2026-08-11", originalShiftCode: "morning" });
});

test("invalid workbook inputs fail as clean 400 errors", async () => {
  for (const file of [undefined, { originalname: "x.xls", buffer: Buffer.from("x") }, { originalname: "x.xlsx", buffer: Buffer.from("bad") }])
    await assert.rejects(parseShiftWorkbook(file), (error) => error instanceof ShiftImportError && error.status === 400);
  const workbook = new ExcelJS.Workbook(); workbook.addWorksheet("x").addRow(["email"]);
  const buffer = await workbook.xlsx.writeBuffer();
  await assert.rejects(parseShiftWorkbook({ originalname: "x.xlsx", buffer: Buffer.from(buffer) }), (error) => error.status === 400);
});

test("preview normalizes identity/code/date, derives position, and remains read-only", async () => {
  const fixture = db();
  const result = await validateShiftImportRows([row("morning", "11/8/2026", " NGOC@EXAMPLE.COM ")], fixture.client);
  assert.deepEqual(result.preview.summary, { totalRows: 1, validRows: 1, invalidRows: 0 });
  assert.deepEqual(result.preview.dateRange, { startDate: "2026-08-11", endDate: "2026-08-11" });
  assert.equal(result.preview.rows[0].status, "VALID");
  assert.equal(result.preview.rows[0].employee.id, 7);
  assert.equal(result.assignments[0].position, "HOUSEKEEPING");
  assert.equal(fixture.state.created, null);
});

test("row validation reports missing/ineligible identities, Shift, and invalid date safely", async () => {
  const inactive = structuredClone(staff); inactive.user.isActive = false;
  const result = await validateShiftImportRows([
    row("MORNING", "2026-08-11", "missing@example.com", 2),
    row("UNKNOWN", "2026-08-11", "ngoc@example.com", 3),
    row("MORNING", "31-08-2026", "ngoc@example.com", 4),
    row("MORNING", "2026-08-12", "ngoc@example.com", 5),
  ], db({ staffs: [inactive] }).client);
  assert.deepEqual(result.preview.rows.map((item) => item.validationErrors), [
    ["EMPLOYEE_NOT_FOUND"], ["SHIFT_NOT_FOUND"], ["INVALID_DATE"], ["EMPLOYEE_INELIGIBLE"],
  ]);
  assert.doesNotMatch(JSON.stringify(result.preview), /password|Prisma|P2002/i);
});

test("same-file exact duplicate and overlap are rejected while adjacency is accepted", async () => {
  const duplicate = await validateShiftImportRows([row("MORNING"), row("MORNING", "2026-08-11", "ngoc@example.com", 3)], db().client);
  assert.equal(duplicate.preview.rows[0].status, "VALID");
  assert.deepEqual(duplicate.preview.rows[1].validationErrors, ["DUPLICATE_ASSIGNMENT"]);
  const overlap = await validateShiftImportRows([row("MORNING"), row("OVERLAP", "2026-08-11", "ngoc@example.com", 3)], db().client);
  assert.deepEqual(overlap.preview.rows[1].validationErrors, ["OVERLAPPING_SHIFT"]);
  const adjacent = await validateShiftImportRows([row("MORNING"), row("AFTERNOON", "2026-08-11", "ngoc@example.com", 3)], db().client);
  assert.equal(adjacent.preview.summary.validRows, 2);
});

test("DB duplicate, overlap, adjacency and overnight use the shared interval contract", async () => {
  const existing = [{ staffId: 7, shiftId: 1, workDate: new Date("2026-08-11T00:00:00Z"), shift: shifts[0] }];
  assert.deepEqual((await validateShiftImportRows([row("MORNING")], db({ existing }).client)).preview.rows[0].validationErrors, ["DUPLICATE_ASSIGNMENT"]);
  assert.deepEqual((await validateShiftImportRows([row("OVERLAP")], db({ existing }).client)).preview.rows[0].validationErrors, ["OVERLAPPING_SHIFT"]);
  assert.equal((await validateShiftImportRows([row("AFTERNOON")], db({ existing }).client)).preview.rows[0].status, "VALID");
  const nightExisting = [{ staffId: 7, shiftId: 4, workDate: new Date("2026-08-11T00:00:00Z"), shift: shifts[3] }];
  const late = { id: 5, code: "LATE", name: "Late", startTime: time("23:00:00"), endTime: time("02:00:00") };
  assert.deepEqual((await validateShiftImportRows([row("LATE")], db({ shiftRows: [...shifts, late], existing: nightExisting }).client)).preview.rows[0].validationErrors, ["OVERLAPPING_SHIFT"]);
});

test("JSON revalidation is strict and cannot trust forged validation metadata", () => {
  assert.deepEqual(parseImportRequest({ rows: [row()] }).length, 1);
  for (const value of [null, {}, { rows: "x" }, { rows: [{ ...row(), valid: true }] }, { rows: [null] }, { rows: [], token: "x" }])
    assert.throws(() => parseImportRequest(value), ShiftImportError);
});

test("confirm revalidates, atomically creates in row order, and maps P2002", async () => {
  const fixture = db();
  assert.deepEqual(await confirmShiftImport([row("MORNING"), row("MORNING", "2026-08-12")], fixture.client), { imported: 2 });
  assert.deepEqual(fixture.state.created.map((item) => item.workDate.toISOString().slice(0, 10)), ["2026-08-11", "2026-08-12"]);
  const stale = db({ existing: [{ staffId: 7, shiftId: 1, workDate: new Date("2026-08-11T00:00:00Z"), shift: shifts[0] }] });
  await assert.rejects(confirmShiftImport([row()], stale.client), (error) => error.status === 400);
  assert.equal(stale.state.created, null);
  const conflict = new Error("unique"); conflict.code = "P2002";
  await assert.rejects(confirmShiftImport([row()], db({ createError: conflict }).client), (error) => error.status === 409 && !error.message.includes("P2002"));
});

test("routes share one content-negotiated preview path, require SHIFT_CREATE, and precede parameter delete", () => {
  const route = (method, path) => staffShiftsRouter.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);
  const preview = route("post", "/import/preview"); const confirm = route("post", "/import/confirm"); const remove = route("delete", "/:assignmentId");
  assert.equal(preview.route.stack[1].handle.requiredPermission, "SHIFT_CREATE");
  assert.equal(confirm.route.stack[1].handle.requiredPermission, "SHIFT_CREATE");
  assert.ok(staffShiftsRouter.stack.indexOf(preview) < staffShiftsRouter.stack.indexOf(remove));
  assert.ok(staffShiftsRouter.stack.indexOf(confirm) < staffShiftsRouter.stack.indexOf(remove));
});

test("Swagger documents multipart and JSON preview plus strict atomic confirm", () => {
  const preview = swaggerSpec.paths["/api/staff/shifts/import/preview"].post;
  assert.ok(preview.requestBody.content["multipart/form-data"]);
  assert.ok(preview.requestBody.content["application/json"]);
  assert.equal(swaggerSpec.components.schemas.ShiftImportRequest.additionalProperties, false);
  assert.ok(swaggerSpec.paths["/api/staff/shifts/import/confirm"].post);
});
