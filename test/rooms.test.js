import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma.js";
import * as adminRooms from "../src/controllers/room-admin.controller.js";
import * as publicRooms from "../src/controllers/room.controller.js";
import { adminRoomsRouter, staffRoomsRouter } from "../src/routes/room.routes.js";
import { parseAvailabilityDates } from "../src/validators/room.validator.js";

const originals = {};
const methods = [
  ["room", "findFirst"], ["room", "findUnique"], ["room", "findMany"],
  ["room", "count"], ["room", "create"], ["room", "update"],
  ["roomType", "findFirst"],
];

test.beforeEach(() => {
  for (const [model, method] of methods) originals[`${model}.${method}`] = prisma[model][method];
});
test.afterEach(() => {
  for (const [model, method] of methods) prisma[model][method] = originals[`${model}.${method}`];
});

const roomType = {
  id: 2, name: "Deluxe", description: "Sea view", capacity: 2,
  basePrice: 100, isActive: true, amenities: [], images: [],
};
const room = { id: 1, name: "101", status: "VACANT_CLEAN", isActive: true, roomType };

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

async function invoke(handler, { body = {}, params = {}, query = {} } = {}) {
  const res = response();
  await handler({ body, params, query }, res);
  return res.state;
}

function assertCanonicalPagination(result, expectedLimit) {
  assert.equal(result.body.success, true);
  assert.ok(Array.isArray(result.body.data));
  assert.equal(result.body.data.length, 1);
  assert.deepEqual(result.body.pagination, {
    page: 1,
    limit: expectedLimit,
    total: 1,
    totalPages: 1,
    hasPrev: false,
    hasNext: false,
  });
  assert.equal(result.body.data.items, undefined);
  assert.equal(result.body.data.meta, undefined);
  assert.equal(result.body.data.pagination, undefined);
}

test("Room create validates required fields", async () => {
  assert.equal((await invoke(adminRooms.create, { body: {} })).status, 400);
  assert.equal((await invoke(adminRooms.create, { body: { name: "101" } })).status, 400);
});

test("Room create rejects duplicate active name and inactive/missing RoomType", async () => {
  prisma.room.findFirst = async () => room;
  prisma.roomType.findFirst = async () => roomType;
  assert.equal((await invoke(adminRooms.create, { body: { name: "101", roomTypeId: 2 } })).status, 409);

  prisma.room.findFirst = async () => null;
  prisma.roomType.findFirst = async () => null;
  assert.equal((await invoke(adminRooms.create, { body: { name: "102", roomTypeId: 2 } })).status, 404);
});

test("Room create sets safe defaults and returns nested RoomType", async () => {
  prisma.room.findFirst = async () => null;
  prisma.roomType.findFirst = async () => roomType;
  prisma.room.create = async ({ data }) => ({ ...room, ...data });
  const result = await invoke(adminRooms.create, { body: { name: " 101 ", roomTypeId: 2 } });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.status, "VACANT_CLEAN");
  assert.equal(result.body.data.isActive, true);
  assert.equal(result.body.data.roomType.name, "Deluxe");
});

test("Room resource update rejects status and validates duplicate rename", async () => {
  prisma.room.findFirst = async ({ where }) => where.id?.not ? room : room;
  assert.equal((await invoke(adminRooms.update, { params: { id: "1" }, body: { status: "BAD" } })).status, 400);
  assert.equal((await invoke(adminRooms.update, { params: { id: "1" }, body: { name: "102" } })).status, 409);

  let calls = 0;
  prisma.room.findFirst = async () => (++calls === 1 ? room : null);
  prisma.room.update = async ({ data }) => ({ ...room, ...data });
  const updated = await invoke(adminRooms.update, { params: { id: "1" }, body: { name: "102" } });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.name, "102");
});

test("Room status update accepts only a valid RoomStatus", async () => {
  assert.equal((await invoke(adminRooms.updateStatus, { params: { id: "1" }, body: { status: "BAD" } })).status, 400);
  assert.equal((await invoke(adminRooms.updateStatus, { params: { id: "1" }, body: { status: "OUT_OF_SERVICE", name: "x" } })).status, 400);
  prisma.room.findFirst = async () => room;
  prisma.room.update = async ({ data }) => ({ ...room, ...data });
  const result = await invoke(adminRooms.updateStatus, { params: { id: "1" }, body: { status: "OUT_OF_SERVICE" } });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.status, "OUT_OF_SERVICE");
});

test("Room soft delete only accepts active Room and repeated delete is 404", async () => {
  prisma.room.findFirst = async () => room;
  let updateData;
  prisma.room.update = async ({ data }) => { updateData = data; return room; };
  assert.equal((await invoke(adminRooms.remove, { params: { id: "1" } })).status, 200);
  assert.equal(updateData.isActive, false);
  prisma.room.findFirst = async () => null;
  assert.equal((await invoke(adminRooms.remove, { params: { id: "1" } })).status, 404);
});

test("public detail and public/staff lists return complete Room data with canonical pagination", async () => {
  prisma.room.findUnique = async () => room;
  const detail = await invoke(publicRooms.getById, { params: { id: "1" } });
  assert.equal(detail.body.data.roomType.description, "Sea view");

  prisma.room.findMany = async () => [room];
  prisma.room.count = async () => 1;
  const publicList = await invoke(publicRooms.list, { query: {} });
  assert.equal(publicList.status, 200);
  assertCanonicalPagination(publicList, 6);

  const staffList = await invoke(adminRooms.list, { query: { page: "1", limit: "10" } });
  assert.equal(staffList.status, 200);
  assertCanonicalPagination(staffList, 10);
});

test("availability dates reject invalid ranges and accept adjacent valid dates", () => {
  assert.ok(parseAvailabilityDates({ startDate: "2026-09-02" }).error);
  assert.ok(parseAvailabilityDates({ startDate: "2026-09-03", endDate: "2026-09-03" }).error);
  const valid = parseAvailabilityDates({ startDate: "2026-09-02", endDate: "2026-09-03" });
  assert.ok(valid.start < valid.end);
});

test("Room admin and staff REST routes have separate responsibilities", () => {
  const permission = (router, method, path) => router.stack
    .find((layer) => layer.route?.path === path && layer.route.methods[method])
    .route.stack.map((layer) => layer.handle.requiredPermission).find(Boolean);
  assert.equal(permission(adminRoomsRouter, "post", "/"), "ROOM_CREATE");
  assert.equal(permission(adminRoomsRouter, "patch", "/:id"), "ROOM_UPDATE");
  assert.equal(permission(adminRoomsRouter, "patch", "/:id/status"), "ROOM_UPDATE");
  assert.equal(permission(adminRoomsRouter, "delete", "/:id"), "ROOM_DELETE");
  assert.equal(permission(staffRoomsRouter, "get", "/"), "ROOM_READ");
  assert.equal(permission(staffRoomsRouter, "get", "/:id"), "ROOM_READ");
  assert.equal(permission(staffRoomsRouter, "patch", "/:id/status"), "ROOM_UPDATE");
  assert.equal(staffRoomsRouter.stack.some((l) => l.route?.methods.post), false);
  assert.equal(staffRoomsRouter.stack.some((l) => l.route?.methods.delete), false);
});

test("Room feature controllers retain centralized response ownership", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const path of ["../src/controllers/room-admin.controller.js", "../src/controllers/room.controller.js"]) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  }
});
