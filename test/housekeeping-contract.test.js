import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { swaggerSpec } from "../src/docs/swagger.js";
import { houseKeepingRoutes } from "../src/routes/housekeeping.routes.js";
import { parsePageLimit } from "../src/utils/pagination.js";
import { HOUSEKEEPING_TASK_SELECT, presentHousekeepingTask } from "../src/presenters/housekeeping.presenter.js";
import {
  HousekeepingDomainError,
  buildHousekeepingListWhere,
  housekeepingTransitionData,
  mapHousekeepingError,
  normalizeHousekeepingStatus,
  parseHousekeepingId,
  validateHousekeepingCreate,
  validateHousekeepingUpdate,
} from "../src/validators/housekeeping.validator.js";
import {
  ensureBookingRoomCompatibility,
  requireEligibleHousekeepingStaff,
  requireHousekeepingBooking,
  requireHousekeepingRoom,
  resolveCurrentHousekeepingStaffId,
} from "../src/services/housekeeping.service.js";

const now = new Date("2026-09-04T10:00:00.000Z");
const baseTask = (overrides = {}) => ({
  id: 1, bookingId: 2, roomId: 3, type: "CLEANING", status: "PENDING",
  note: null, staffId: 4, createdAt: now, startedAt: null, completedAt: null,
  updatedAt: now, room: { id: 3, name: "301" },
  staff: { id: 4, position: "HOUSEKEEPING", user: { fullName: "Safe Name" } },
  ...overrides,
});

test("Housekeeping schema adds only nullable status timestamps through additive migration", async () => {
  const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  const migration = await readFile(new URL("../prisma/migrations/20260904180000_housekeeping_contract_foundation/migration.sql", import.meta.url), "utf8");
  assert.match(schema, /startedAt\s+DateTime\?\s+@map\("started_at"\)/);
  assert.match(schema, /completedAt\s+DateTime\?\s+@map\("completed_at"\)/);
  assert.match(migration, /ADD COLUMN `started_at` DATETIME\(3\) NULL/);
  assert.match(migration, /ADD COLUMN `completed_at` DATETIME\(3\) NULL/);
  assert.doesNotMatch(migration, /UPDATE|DROP|DELETE|NOT NULL/i);
});

test("canonical presenter maps DONE to COMPLETED and exposes one safe shape", () => {
  const result = presentHousekeepingTask(baseTask({ status: "DONE" }));
  assert.deepEqual(Object.keys(result), [
    "id", "bookingId", "roomId", "type", "status", "note", "staffId",
    "createdAt", "startedAt", "completedAt", "updatedAt", "room", "staff",
  ]);
  assert.equal(result.status, "COMPLETED");
  assert.deepEqual(result.staff, { id: 4, fullName: "Safe Name", position: "HOUSEKEEPING" });
  assert.equal(JSON.stringify(result).includes("email"), false);
  assert.equal(JSON.stringify(result).includes("phone"), false);
  assert.equal(JSON.stringify(result).includes("password"), false);
  assert.equal(HOUSEKEEPING_TASK_SELECT.staff.select.user.select.email, undefined);
});

test("canonical status accepts Java values only and never accepts DONE input", () => {
  assert.equal(normalizeHousekeepingStatus("PENDING"), "PENDING");
  assert.equal(normalizeHousekeepingStatus("IN_PROGRESS"), "IN_PROGRESS");
  assert.equal(normalizeHousekeepingStatus("COMPLETED"), "DONE");
  assert.throws(() => normalizeHousekeepingStatus("DONE"), { code: "INVALID_STATUS" });
});

test("create validates required IDs/type and rejects server-owned or unknown fields", () => {
  assert.deepEqual(validateHousekeepingCreate({ roomId: 3, bookingId: 2, type: "INSPECTION", note: "ok", staffId: 4 }), {
    roomId: 3, bookingId: 2, type: "INSPECTION", note: "ok", staffId: 4,
  });
  for (const body of [
    {}, { roomId: 0, type: "CLEANING" }, { roomId: 1, bookingId: "x", type: "CLEANING" },
    { roomId: 1, type: "OTHER" }, { roomId: 1, type: "CLEANING", staffId: -1 },
    { roomId: 1, type: "CLEANING", status: "PENDING" },
    { roomId: 1, type: "CLEANING", startedAt: now },
  ]) assert.throws(() => validateHousekeepingCreate(body), HousekeepingDomainError);
});

test("update permits only status note and Staff.id assignment", () => {
  assert.deepEqual(validateHousekeepingUpdate({ status: "COMPLETED", note: null, staffId: 4 }), {
    status: "DONE", note: null, staffId: 4,
  });
  for (const field of ["roomId", "type", "bookingId", "createdAt", "startedAt", "completedAt"])
    assert.throws(() => validateHousekeepingUpdate({ [field]: 1 }), { code: "INVALID_BODY" });
  assert.throws(() => validateHousekeepingUpdate({}), { code: "INVALID_BODY" });
  assert.throws(() => validateHousekeepingUpdate({ note: 1 }), { code: "INVALID_NOTE" });
});

test("timestamp semantics preserve first start/completion and permit Java-compatible regression", () => {
  assert.deepEqual(housekeepingTransitionData(baseTask(), "IN_PROGRESS", now), { status: "IN_PROGRESS", startedAt: now });
  const startedAt = new Date("2026-09-04T09:00:00.000Z");
  assert.deepEqual(housekeepingTransitionData(baseTask({ status: "IN_PROGRESS", startedAt }), "DONE", now), { status: "DONE", completedAt: now });
  const completedAt = new Date("2026-09-04T09:30:00.000Z");
  assert.deepEqual(housekeepingTransitionData(baseTask({ status: "DONE", startedAt, completedAt }), "DONE", now), { status: "DONE" });
  assert.deepEqual(housekeepingTransitionData(baseTask(), "DONE", now), { status: "DONE", completedAt: now });
  assert.deepEqual(housekeepingTransitionData(baseTask({ status: "DONE", startedAt, completedAt }), "PENDING", now), { status: "PENDING" });
});

test("ID and not-found domain errors map deterministically", () => {
  for (const value of [0, -1, 1.5, "x", Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => parseHousekeepingId(value), { code: "INVALID_ID" });
  assert.deepEqual(mapHousekeepingError(new HousekeepingDomainError("INVALID_ID", "bad")), { status: 400, message: "bad" });
  assert.deepEqual(mapHousekeepingError(new HousekeepingDomainError("TASK_NOT_FOUND", "missing")), { status: 404, message: "missing" });
});

test("Room Booking and Staff validation uses Node relations without leaking identity", async () => {
  const client = {
    room: { findFirst: async ({ where }) => where.id === 3 ? { id: 3 } : null },
    booking: { findUnique: async ({ where }) => where.id === 2 ? { id: 2, roomId: 3 } : null },
    staff: { findUnique: async ({ where }) => {
      if (where.id === 4) return { id: 4, position: "HOUSEKEEPING", user: { isActive: true } };
      if (where.id === 5) return { id: 5, position: "RECEPTION", user: { isActive: true } };
      if (where.id === 6) return { id: 6, position: "HOUSEKEEPING", user: { isActive: false } };
      return null;
    } },
  };
  assert.deepEqual(await requireHousekeepingRoom(client, 3), { id: 3 });
  await assert.rejects(requireHousekeepingRoom(client, 99), { code: "ROOM_NOT_FOUND" });
  const booking = await requireHousekeepingBooking(client, 2);
  await assert.rejects(requireHousekeepingBooking(client, 99), { code: "BOOKING_NOT_FOUND" });
  assert.doesNotThrow(() => ensureBookingRoomCompatibility({ booking, roomId: 3, type: "INSPECTION" }));
  assert.throws(() => ensureBookingRoomCompatibility({ booking, roomId: 9, type: "INSPECTION" }), { code: "BOOKING_ROOM_MISMATCH" });
  assert.doesNotThrow(() => ensureBookingRoomCompatibility({ booking, roomId: 9, type: "CLEANING" }));
  assert.deepEqual(await requireEligibleHousekeepingStaff(client, 4), { id: 4, position: "HOUSEKEEPING", user: { isActive: true } });
  await assert.rejects(requireEligibleHousekeepingStaff(client, 99), { code: "STAFF_NOT_FOUND" });
  await assert.rejects(requireEligibleHousekeepingStaff(client, 5), { code: "STAFF_INELIGIBLE" });
  await assert.rejects(requireEligibleHousekeepingStaff(client, 6), { code: "STAFF_INELIGIBLE" });
});

test("controllers consistently select/present responses and use centralized response helpers", async () => {
  const source = await readFile(new URL("../src/controllers/housekeeping.controller.js", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/services/housekeeping.service.js", import.meta.url), "utf8");
  for (const operation of ["list", "listMine", "getById", "create", "update"])
    assert.match(source, new RegExp(`export const ${operation} = `));
  assert.match(service, /select: HOUSEKEEPING_TASK_SELECT/g);
  assert.match(service, /presentHousekeepingTask/g);
  assert.match(source, /presentHousekeepingTask/g);
  assert.doesNotMatch(source, /prisma\.housekeepingTask/);
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json/);
  assert.doesNotMatch(source, /error\.message/);
});

test("OpenAPI documents canonical status timestamps immutable fields and Java pagination default", () => {
  const schema = swaggerSpec.components.schemas.Housekeeping;
  assert.deepEqual(swaggerSpec.components.schemas.HousekeepingStatus.enum, ["PENDING", "IN_PROGRESS", "COMPLETED"]);
  for (const field of ["startedAt", "completedAt"]) assert.equal(schema.properties[field].nullable, true);
  assert.equal(schema.properties.staff.properties, undefined);
  const create = swaggerSpec.components.schemas.HousekeepingCreateRequest;
  assert.deepEqual(create.required, ["roomId", "type"]);
  assert.equal(create.additionalProperties, false);
  const patchSchema = swaggerSpec.components.schemas.HousekeepingPatchRequest;
  assert.equal(patchSchema.additionalProperties, false);
  for (const field of ["roomId", "bookingId", "type", "startedAt", "completedAt"])
    assert.equal(patchSchema.properties[field], undefined);
  const list = swaggerSpec.paths["/api/staff/housekeepings"].get;
  assert.equal(list.parameters.find((item) => item.name === "limit").schema.default, 10);
  for (const path of ["/api/staff/housekeepings", "/api/staff/housekeepings/me"]) {
    const responseSchema = swaggerSpec.paths[path].get.responses[200]
      .content["application/json"].schema;
    assert.equal(responseSchema.properties.data.type, "array");
    assert.equal(
      responseSchema.properties.pagination.$ref,
      "#/components/schemas/Pagination",
    );
    assert.equal(responseSchema.properties.data.properties, undefined);
  }
  assert.equal(swaggerSpec.paths["/api/admin/housekeepings/{id}"], undefined);
});

test("global and current-staff list filters preserve distinct Java semantics", () => {
  assert.deepEqual(buildHousekeepingListWhere({ status: "DONE", bookingId: 8, q: "301" }), {
    status: "DONE", bookingId: 8, room: { name: { contains: "301" } },
  });
  const mine = buildHousekeepingListWhere({ status: "IN_PROGRESS", bookingId: 8, q: "linen", staffId: 12 });
  assert.deepEqual(mine, {
    staffId: 12, status: "IN_PROGRESS", bookingId: 8,
    OR: [{ room: { name: { contains: "linen" } } }, { note: { contains: "linen" } }],
  });
  assert.equal(JSON.stringify(buildHousekeepingListWhere({ q: "name" })).includes("staff"), false);
});

test("current Staff identity is resolved only from authenticated User", async () => {
  const calls = [];
  const client = { staff: { findUnique: async (args) => { calls.push(args); return { id: 12 }; } } };
  assert.equal(await resolveCurrentHousekeepingStaffId(client, 44), 12);
  assert.deepEqual(calls, [{ where: { userId: 44 }, select: { id: true } }]);
  await assert.rejects(resolveCurrentHousekeepingStaffId({ staff: { findUnique: async () => null } }, 45), {
    code: "STAFF_NOT_FOUND",
  });
});

test("canonical staff routes mount once and register me before the id parameter", async () => {
  const routeAggregator = await readFile(new URL("../src/routes/index.js", import.meta.url), "utf8");
  const routes = await readFile(new URL("../src/routes/housekeeping.routes.js", import.meta.url), "utf8");
  assert.match(routeAggregator, /\["\/api\/staff\/housekeepings", houseKeepingRoutes\]/);
  const registeredPaths = houseKeepingRoutes.stack.filter((layer) => layer.route).map((layer) => layer.route.path);
  assert.equal(registeredPaths.indexOf("/me") < registeredPaths.indexOf("/:id"), true);
  assert.match(routes, /"\/me"[\s\S]*requirePermission\("HOUSEKEEPING_TASK_READ"\)[\s\S]*housekeepingController\.listMine/);
});

test("Housekeeping pagination remains page 1 limit 10 and maximum 100", () => {
  assert.deepEqual(parsePageLimit({ query: {} }, { maxLimit: 100, defaultLimit: 10 }), {
    page: 1, limit: 10, skip: 0,
  });
  assert.deepEqual(parsePageLimit({ query: { page: "3", limit: "999" } }, { maxLimit: 100, defaultLimit: 10 }), {
    page: 3, limit: 100, skip: 200,
  });
});

test("Housekeeping OpenAPI exposes only canonical staff routes", () => {
  for (const suffix of ["", "/me", "/{id}"])
    assert.ok(swaggerSpec.paths[`/api/staff/housekeepings${suffix}`]);
  for (const suffix of ["", "/{id}"])
    assert.equal(swaggerSpec.paths[`/api/admin/housekeepings${suffix}`], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/housekeepings/me"], undefined);
  const globalDescription = swaggerSpec.paths["/api/staff/housekeepings"].get.description;
  const mineDescription = swaggerSpec.paths["/api/staff/housekeepings/me"].get.description;
  assert.match(globalDescription, /Room name only/);
  assert.doesNotMatch(globalDescription, /Staff name/);
  assert.match(mineDescription, /authenticated User/);
  assert.match(mineDescription, /Room name or task note/);
});
