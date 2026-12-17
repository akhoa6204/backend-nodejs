import assert from "node:assert/strict";
import test from "node:test";
import { addMaintenancePhotos, MAX_PHOTOS_PER_TICKET, removeMaintenancePhoto } from "../src/services/maintenance-media.service.js";
import {
  createMaintenanceSchedule,
  hotelToday,
  parseScheduleCreate,
  parseScheduleUpdate,
  runDueMaintenanceSchedules,
} from "../src/services/maintenance-schedule.service.js";

const ticket = (photos = []) => ({
  id: 7, roomId: 1, room: null, location: null, category: "AC", description: "Leak", priority: "HIGH", status: "OPEN",
  vendor: null, note: null, blocksRoom: false, expectedDoneAt: null, resolvedAt: null, reportedById: 1, scheduleId: null,
  photos, createdAt: new Date("2026-12-01T00:00:00Z"), updatedAt: new Date("2026-12-01T00:00:00Z"),
});

function photoClient(initial = []) {
  const photos = [...initial];
  return {
    photos,
    maintenanceTicket: { findUnique: async () => ticket(photos.map((p) => ({ ...p }))) },
    maintenancePhoto: {
      createMany: async ({ data }) => { data.forEach((row) => photos.push({ id: photos.length + 1, ...row })); },
      findFirst: async ({ where }) => photos.find((p) => p.id === where.id && p.ticketId === where.ticketId) ?? null,
      delete: async ({ where }) => { photos.splice(photos.findIndex((p) => p.id === where.id), 1); },
    },
  };
}

test("photos upload to the ticket and show on it", async () => {
  const client = photoClient();
  const upload = async (file) => ({ url: `https://img/${file.originalname}`, publicId: file.originalname });
  const result = await addMaintenancePhotos("7", [{ originalname: "a.jpg" }, { originalname: "b.jpg" }], { client, upload });
  assert.deepEqual(result.photos.map((p) => p.url), ["https://img/a.jpg", "https://img/b.jpg"]);
});

test("a ticket keeps at most 10 photos and needs at least one file", async () => {
  const existing = Array.from({ length: MAX_PHOTOS_PER_TICKET }, (_, i) => ({ id: i + 1, ticketId: 7, url: "u", publicId: "p" }));
  const upload = async () => ({ url: "u", publicId: "p" });
  await assert.rejects(addMaintenancePhotos("7", [{}], { client: photoClient(existing), upload }), { code: "TOO_MANY_PHOTOS" });
  await assert.rejects(addMaintenancePhotos("7", [], { client: photoClient(), upload }), { code: "PHOTO_REQUIRED" });
});

test("removing a photo deletes the row and the stored image", async () => {
  const client = photoClient([{ id: 1, ticketId: 7, url: "u", publicId: "maintenance/x" }]);
  const destroyed = [];
  const result = await removeMaintenancePhoto("7", "1", { client, destroy: async (id) => destroyed.push(id) });
  assert.deepEqual(result.photos, []);
  assert.deepEqual(destroyed, ["maintenance/x"]);
  await assert.rejects(removeMaintenancePhoto("7", "9", { client, destroy: async () => {} }), { code: "PHOTO_NOT_FOUND" });
});

test("schedule validation needs a place, a 1-365 day interval and a date", () => {
  const base = { category: "AC", description: "Clean filter", intervalDays: 90, nextDueAt: "2027-01-05" };
  assert.throws(() => parseScheduleCreate(base), /roomId or location/);
  assert.throws(() => parseScheduleCreate({ ...base, roomId: 1, intervalDays: 0 }), /intervalDays/);
  assert.throws(() => parseScheduleCreate({ ...base, roomId: 1, nextDueAt: "05/01/2027" }), /nextDueAt/);
  const parsed = parseScheduleCreate({ ...base, location: "Lobby" });
  assert.equal(parsed.location, "Lobby");
  assert.equal(parsed.priority, "MEDIUM");
  assert.throws(() => parseScheduleUpdate({}), /at least one field/);
  assert.deepEqual(parseScheduleUpdate({ isActive: false }), { isActive: false });
});

test("creating a schedule for a missing room is refused", async () => {
  const client = { room: { findUnique: async () => null } };
  await assert.rejects(
    createMaintenanceSchedule({ roomId: 99, category: "AC", description: "x", intervalDays: 30, nextDueAt: "2027-01-01" }, { client }),
    { code: "ROOM_NOT_FOUND" },
  );
});

test("hotel today follows UTC+7", () => {
  assert.equal(hotelToday(new Date("2026-12-17T18:30:00Z")).toISOString().slice(0, 10), "2026-12-18");
  assert.equal(hotelToday(new Date("2026-12-17T10:00:00Z")).toISOString().slice(0, 10), "2026-12-17");
});

test("due schedules open one ticket and move the next due date past today", async () => {
  const schedules = [
    { id: 1, roomId: 3, location: null, category: "AC", description: "Clean", priority: "LOW", intervalDays: 30, nextDueAt: new Date("2026-11-01T00:00:00Z"), createdById: 2 },
    { id: 2, roomId: null, location: "Pool", category: "Pump", description: "Check", priority: "MEDIUM", intervalDays: 7, nextDueAt: new Date("2026-12-17T00:00:00Z"), createdById: 2 },
  ];
  const created = [];
  const updates = {};
  const client = {
    maintenanceSchedule: {
      findMany: async ({ where }) => {
        assert.equal(where.isActive, true);
        return schedules;
      },
      update: async ({ where, data }) => { updates[where.id] = data.nextDueAt.toISOString().slice(0, 10); },
    },
    maintenanceTicket: {
      findFirst: async ({ where }) => (where.scheduleId === 2 ? { id: 50 } : null),
      create: async ({ data }) => created.push(data),
    },
  };
  const result = await runDueMaintenanceSchedules({ client, now: new Date("2026-12-17T03:00:00Z") });
  assert.deepEqual(result, { due: 2, created: 1 });
  assert.equal(created[0].scheduleId, 1);
  assert.equal(created[0].note, "Bảo trì định kỳ");
  assert.equal(created[0].roomId, 3);
  assert.equal(updates[1], "2026-12-31");
  assert.equal(updates[2], "2026-12-24");
});
