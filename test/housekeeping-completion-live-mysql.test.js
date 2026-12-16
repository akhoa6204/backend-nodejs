import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import { presentHousekeepingTask } from "../src/presenters/housekeeping.presenter.js";
import {
  updateHousekeepingTask,
  updateHousekeepingTaskInTransaction,
} from "../src/services/housekeeping.service.js";

const LIVE = process.env.RUN_LIVE_MYSQL_HOUSEKEEPING_COMPLETION === "1";
const liveTest = (name, fn) => test(name, { skip: !LIVE }, fn);
const prefix = `P94D_${randomUUID().replaceAll("-", "")}`;
const ids = { roomType: null, rooms: [], bookings: [], tasks: [] };

async function makeRoom(label, status = "VACANT_DIRTY") {
  const room = await prisma.room.create({
    data: { name: `${prefix}_${label}`, roomTypeId: ids.roomType, status },
  });
  ids.rooms.push(room.id);
  return room;
}

async function makeBooking(room, label, status = "CONFIRMED") {
  const booking = await prisma.booking.create({ data: {
    bookingCode: `${prefix}_${label}`, roomId: room.id, status,
    checkIn: new Date("2026-10-01T00:00:00.000Z"),
    checkOut: new Date("2026-10-02T00:00:00.000Z"),
    fullName: "Phase 9.4D fixture", phone: "0000000000",
  } });
  ids.bookings.push(booking.id);
  return booking;
}

async function makeTask(room, { bookingId = null, type = "CLEANING", status = "PENDING", startedAt = null } = {}) {
  const task = await prisma.housekeepingTask.create({ data: {
    roomId: room.id, bookingId, type, status, startedAt,
    workDate: new Date("2026-09-05T00:00:00.000Z"),
  } });
  ids.tasks.push(task.id);
  return task;
}

test.after(async () => {
  if (!LIVE) return;
  await prisma.housekeepingTask.deleteMany({ where: { id: { in: ids.tasks } } });
  await prisma.booking.deleteMany({ where: { id: { in: ids.bookings } } });
  await prisma.room.deleteMany({ where: { id: { in: ids.rooms } } });
  if (ids.roomType) await prisma.roomType.deleteMany({ where: { id: ids.roomType } });
  assert.equal(await prisma.housekeepingTask.count({ where: { id: { in: ids.tasks } } }), 0);
  assert.equal(await prisma.booking.count({ where: { id: { in: ids.bookings } } }), 0);
  assert.equal(await prisma.room.count({ where: { id: { in: ids.rooms } } }), 0);
  await prisma.$disconnect();
});

liveTest("Phase 9.4D live MySQL completion is atomic and preserves Room semantics", async () => {
  ids.roomType = (await prisma.roomType.create({
    data: { name: `${prefix}_TYPE`, capacity: 2, basePrice: "100.00" },
  })).id;
  const now = new Date();

  const vacantRoom = await makeRoom("VACANT");
  const direct = await makeTask(vacantRoom);
  let result = await updateHousekeepingTask(prisma, {
    id: direct.id, input: { status: "DONE" }, authenticatedUserId: null, now,
  });
  assert.equal(presentHousekeepingTask(result.task).status, "COMPLETED");
  assert.equal(result.task.startedAt, null);
  assert.ok(result.task.completedAt);
  assert.equal((await prisma.room.findUnique({ where: { id: vacantRoom.id } })).status, "VACANT_CLEAN");

  const occupiedRoom = await makeRoom("OCCUPIED", "OCCUPIED_DIRTY");
  await makeBooking(occupiedRoom, "OCCUPIED_BOOKING", "CHECKED_IN");
  const occupiedTask = await makeTask(occupiedRoom, { status: "IN_PROGRESS", startedAt: new Date(now.getTime() - 1000) });
  result = await updateHousekeepingTask(prisma, {
    id: occupiedTask.id, input: { status: "DONE" }, authenticatedUserId: null, now,
  });
  assert.equal(result.task.startedAt.getTime(), now.getTime() - 1000);
  assert.equal((await prisma.room.findUnique({ where: { id: occupiedRoom.id } })).status, "OCCUPIED_CLEAN");

  const outRoom = await makeRoom("OUT", "OUT_OF_SERVICE");
  const outTask = await makeTask(outRoom);
  await updateHousekeepingTask(prisma, {
    id: outTask.id, input: { status: "DONE" }, authenticatedUserId: null, now,
  });
  assert.equal((await prisma.room.findUnique({ where: { id: outRoom.id } })).status, "OUT_OF_SERVICE");

  const inspectionRoom = await makeRoom("INSPECTION");
  const inspectionBooking = await makeBooking(inspectionRoom, "INSPECTION_BOOKING");
  const inspection = await makeTask(inspectionRoom, { bookingId: inspectionBooking.id, type: "INSPECTION" });
  const inspectionResult = await updateHousekeepingTask(prisma, {
    id: inspection.id, input: { status: "DONE" }, authenticatedUserId: null, now,
  });
  assert.equal(inspectionResult.inspectionCompleted, true);
  assert.equal((await prisma.room.findUnique({ where: { id: inspectionRoom.id } })).status, "VACANT_DIRTY");

  const completedAt = inspectionResult.task.completedAt;
  const repeated = await updateHousekeepingTask(prisma, {
    id: inspection.id, input: { status: "DONE" }, authenticatedUserId: null, now: new Date(now.getTime() + 5000),
  });
  assert.equal(repeated.task.completedAt.getTime(), completedAt.getTime());
  assert.equal(repeated.inspectionCompleted, false);

  const rollbackRoom = await makeRoom("ROLLBACK");
  const rollbackTask = await makeTask(rollbackRoom);
  await assert.rejects(prisma.$transaction(async (tx) => {
    await updateHousekeepingTaskInTransaction(tx, {
      locator: { id: rollbackTask.id, roomId: rollbackRoom.id, bookingId: null },
      input: { status: "DONE" }, authenticatedUserId: null, now,
    });
    throw new Error("SIMULATED_POST_WRITE_DATABASE_FAILURE");
  }), /SIMULATED_POST_WRITE_DATABASE_FAILURE/);
  assert.equal((await prisma.housekeepingTask.findUnique({ where: { id: rollbackTask.id } })).status, "PENDING");
  assert.equal((await prisma.room.findUnique({ where: { id: rollbackRoom.id } })).status, "VACANT_DIRTY");

  await updateHousekeepingTask(prisma, {
    id: outTask.id, input: { status: "IN_PROGRESS" }, authenticatedUserId: null, now,
  });
  const backward = await prisma.housekeepingTask.findUnique({ where: { id: outTask.id } });
  assert.equal(backward.status, "IN_PROGRESS");
  assert.ok(backward.completedAt);
  assert.equal((await prisma.room.findUnique({ where: { id: outRoom.id } })).status, "OUT_OF_SERVICE");
});
