import assert from "node:assert/strict";
import test from "node:test";
import { permissionsForRole } from "../src/constants/permissions.js";
import { maintenanceRouter } from "../src/routes/maintenance.routes.js";
import {
  createMaintenanceTicket,
  getMaintenanceSummary,
  listMaintenanceTickets,
  reopenMaintenanceRoom,
  updateMaintenanceTicket,
} from "../src/services/maintenance.service.js";
import { parseMaintenanceCreate } from "../src/validators/maintenance.validator.js";

const NOW = new Date("2026-12-14T06:00:00.000Z");

function fakeClient({ room = { id: 5, status: "VACANT_CLEAN", isActive: true }, ticket = null, otherBlocker = null } = {}) {
  const calls = [];
  const state = { room: room && { ...room }, ticket: ticket && { ...ticket } };
  const withRelations = (data) => ({
    id: 412, roomId: null, location: null, vendor: null, note: null, expectedDoneAt: null, resolvedAt: null, reportedById: null,
    createdAt: NOW, updatedAt: NOW, ...data,
    room: data.roomId ? { id: data.roomId, name: "205", status: state.room?.status, roomType: { id: 3, name: "Family Suite" } } : null,
  });
  const client = {
    calls,
    state,
    $transaction: async (fn) => fn(client),
    $queryRaw: async (strings, ...values) => { calls.push(["lock", strings.join("?").trim(), values]); return [{ id: values[0] }]; },
    room: {
      findUnique: async () => state.room,
      update: async (args) => { calls.push(["room.update", args]); state.room.status = args.data.status; return state.room; },
    },
    maintenanceTicket: {
      create: async (args) => { calls.push(["ticket.create", args]); return withRelations(args.data); },
      findUnique: async () => state.ticket,
      findFirst: async () => otherBlocker,
      update: async (args) => { calls.push(["ticket.update", args]); Object.assign(state.ticket, args.data); return withRelations(state.ticket); },
      findMany: async (args) => { calls.push(["ticket.findMany", args]); return []; },
      count: async (args) => { calls.push(["ticket.count", args]); return 2; },
    },
    booking: { findMany: async () => [] },
  };
  return client;
}

const rejectsCode = (promise, code, status) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code);
  if (status) assert.equal(error.status, status);
  return true;
});

test("create needs a room or a common area, and blocksRoom needs a room", () => {
  assert.equal(parseMaintenanceCreate({ location: "Sảnh", category: "Điện", description: "Đèn chớp" }).priority, "MEDIUM");
  for (const body of [
    { category: "Điện", description: "x" },
    { location: "Sảnh", category: "Điện", description: "x", blocksRoom: true },
    { roomId: 5, category: "", description: "x" },
    { roomId: 5, category: "A", description: "x", priority: "URGENT" },
    { roomId: 5, category: "A", description: "x", extra: 1 },
  ]) assert.throws(() => parseMaintenanceCreate(body), (error) => error.status === 400, JSON.stringify(body));
});

test("blocking a vacant room takes it out of service", async () => {
  const client = fakeClient();
  const ticket = await createMaintenanceTicket({ roomId: 5, category: "Điều hoà", description: "Kêu to", priority: "HIGH", blocksRoom: true }, { userId: 9, client });
  assert.equal(ticket.code, "BT-0412");
  assert.equal(ticket.scope, "ROOM");
  assert.equal(client.state.room.status, "OUT_OF_SERVICE");
  assert.equal(client.calls.find(([name]) => name === "ticket.create")[1].data.reportedById, 9);
});

test("an occupied room cannot be blocked", async () => {
  const client = fakeClient({ room: { id: 5, status: "OCCUPIED_CLEAN", isActive: true } });
  await rejectsCode(createMaintenanceTicket({ roomId: 5, category: "A", description: "x", blocksRoom: true }, { client }), "ROOM_OCCUPIED", 409);
  assert.equal(client.calls.some(([name]) => name === "ticket.create"), false);
});

test("a blocking ticket is finished through reopen-room, which needs both checks", async () => {
  const ticket = { id: 412, roomId: 5, blocksRoom: true, status: "IN_PROGRESS", category: "A", description: "x", priority: "HIGH" };
  const blockedRoom = { id: 5, status: "OUT_OF_SERVICE", isActive: true };
  await rejectsCode(updateMaintenanceTicket(412, { status: "DONE" }, { client: fakeClient({ room: blockedRoom, ticket }) }), "USE_REOPEN_ROOM", 409);
  await assert.rejects(reopenMaintenanceRoom(412, { equipmentTested: true }, { client: fakeClient({ room: blockedRoom, ticket }) }), (error) => error.status === 400);

  const client = fakeClient({ room: blockedRoom, ticket });
  const reopened = await reopenMaintenanceRoom(412, { equipmentTested: true, roomCleaned: true }, { now: NOW, client });
  assert.equal(reopened.status, "DONE");
  assert.equal(reopened.resolvedAt, NOW.toISOString());
  assert.equal(client.state.room.status, "VACANT_CLEAN");
});

test("the room stays out of service while another active ticket blocks it", async () => {
  const ticket = { id: 412, roomId: 5, blocksRoom: true, status: "OPEN", category: "A", description: "x", priority: "LOW" };
  const client = fakeClient({ room: { id: 5, status: "OUT_OF_SERVICE", isActive: true }, ticket, otherBlocker: { id: 413 } });
  await reopenMaintenanceRoom(412, { equipmentTested: true, roomCleaned: true }, { client });
  assert.equal(client.state.room.status, "OUT_OF_SERVICE");
});

test("cancelling a blocking ticket returns the room as needing cleaning", async () => {
  const ticket = { id: 412, roomId: 5, blocksRoom: true, status: "OPEN", category: "A", description: "x", priority: "LOW" };
  const client = fakeClient({ room: { id: 5, status: "OUT_OF_SERVICE", isActive: true }, ticket });
  const updated = await updateMaintenanceTicket(412, { status: "CANCELLED" }, { now: NOW, client });
  assert.equal(updated.status, "CANCELLED");
  assert.equal(client.state.room.status, "VACANT_DIRTY");
});

test("closed tickets only accept a note", async () => {
  const ticket = { id: 412, roomId: null, location: "Sảnh", blocksRoom: false, status: "DONE", category: "A", description: "x", priority: "LOW" };
  await rejectsCode(updateMaintenanceTicket(412, { status: "OPEN" }, { client: fakeClient({ ticket }) }), "MAINTENANCE_CLOSED", 409);
  const updated = await updateMaintenanceTicket(412, { note: "đã thay pin" }, { client: fakeClient({ ticket }) });
  assert.equal(updated.note, "đã thay pin");
});

test("list filters active tickets and common areas", async () => {
  const client = fakeClient();
  const result = await listMaintenanceTickets({ status: "ACTIVE", scope: "COMMON", q: "đèn", page: "1", limit: "10" }, client);
  assert.equal(result.pagination.total, 2);
  const where = client.calls.find(([name]) => name === "ticket.findMany")[1].where;
  assert.deepEqual(where.status, { in: ["OPEN", "IN_PROGRESS", "WAITING_PARTS"] });
  assert.equal(where.roomId, null);
  assert.equal(where.OR.length, 5);
});

test("summary counts open, high and unassigned tickets", async () => {
  const summary = await getMaintenanceSummary({ now: NOW, client: fakeClient() });
  assert.deepEqual(summary, { open: 2, highOpen: 2, unassigned: 2, lastSevenDays: 2, averageResolveHours: null, outOfServiceRooms: [] });
});

test("routes and permissions: housekeeping can report, only reception and managers update", () => {
  const permissionOf = (method, path) => maintenanceRouter.stack
    .find((layer) => layer.route?.path === path && layer.route.methods[method])
    .route.stack.map((layer) => layer.handle).find((handle) => handle.requiredPermission).requiredPermission;
  assert.equal(permissionOf("get", "/"), "MAINTENANCE_READ");
  assert.equal(permissionOf("post", "/"), "MAINTENANCE_CREATE");
  assert.equal(permissionOf("patch", "/:id"), "MAINTENANCE_UPDATE");
  assert.equal(permissionOf("post", "/:id/reopen-room"), "MAINTENANCE_UPDATE");
  assert.ok(permissionsForRole("HOUSEKEEPING").includes("MAINTENANCE_CREATE"));
  assert.ok(!permissionsForRole("HOUSEKEEPING").includes("MAINTENANCE_UPDATE"));
  assert.ok(permissionsForRole("RECEPTIONIST").includes("MAINTENANCE_UPDATE"));
  assert.ok(!permissionsForRole("CUSTOMER").includes("MAINTENANCE_READ"));
});
