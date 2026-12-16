import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import {
  checkOutBooking,
} from "../src/services/booking/stay.service.js";
import {
  updateHousekeepingTask,
  updateHousekeepingTaskInTransaction,
} from "../src/services/housekeeping.service.js";

const LIVE = process.env.RUN_LIVE_MYSQL_HOUSEKEEPING_PATCH === "1";
const liveTest = (name, fn) => test(name, { skip: !LIVE }, fn);
const prefix = `P94E_${randomUUID().replaceAll("-", "")}`;
const ids = { roomType: null, rooms: [], bookings: [], users: [], tasks: [] };
const now = () => new Date();

async function makeRoom(label, status = "VACANT_DIRTY") {
  const value = await prisma.room.create({ data: {
    name: `${prefix}_${label}`, roomTypeId: ids.roomType, status,
  } });
  ids.rooms.push(value.id);
  return value;
}

async function makeTask(room, data = {}) {
  const value = await prisma.housekeepingTask.create({ data: {
    roomId: room.id, workDate: new Date("2026-09-05T00:00:00.000Z"),
    type: "CLEANING", status: "PENDING", ...data,
  } });
  ids.tasks.push(value.id);
  return value;
}

async function makeStaff(label) {
  const value = await prisma.user.create({
    data: {
      fullName: `${prefix} ${label}`,
      email: `${prefix.toLowerCase()}-${label.toLowerCase()}@example.invalid`,
      passwordHash: "not-a-login-account", type: "STAFF",
      staff: { create: { position: "HOUSEKEEPING" } },
    },
    include: { staff: true },
  });
  ids.users.push(value.id);
  return value;
}

async function checkoutFixture(label) {
  const room = await makeRoom(label, "OCCUPIED_CLEAN");
  const booking = await prisma.booking.create({
    data: {
      bookingCode: `${prefix}_${label}_BOOKING`, roomId: room.id,
      status: "CHECKED_IN", checkIn: new Date("2026-10-01T00:00:00.000Z"),
      checkOut: new Date("2026-10-02T00:00:00.000Z"),
      fullName: "Phase 9.4E fixture", phone: "0000000000",
      invoice: { create: {
        invoiceCode: `${prefix}_${label}_INVOICE`, status: "ACTIVE",
        subtotal: "100.00", remainingAmount: "0.00", paidAmount: "100.00",
        items: { create: {
          type: "ROOM", description: "Room", quantity: 1,
          unitPrice: "100.00", totalPrice: "100.00",
        } },
        payments: { create: {
          type: "ROOM_PAYMENT", method: "CASH", status: "SUCCESS",
          amount: "100.00", paidAt: now(),
        } },
      } },
    },
  });
  ids.bookings.push(booking.id);
  const inspection = await makeTask(room, { bookingId: booking.id, type: "INSPECTION" });
  return { room, booking, inspection };
}

test.after(async () => {
  if (!LIVE) return;
  await prisma.housekeepingTask.deleteMany({ where: { id: { in: ids.tasks } } });
  await prisma.booking.deleteMany({ where: { id: { in: ids.bookings } } });
  await prisma.room.deleteMany({ where: { id: { in: ids.rooms } } });
  await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
  if (ids.roomType) await prisma.roomType.deleteMany({ where: { id: ids.roomType } });
  assert.equal(await prisma.housekeepingTask.count({ where: { id: { in: ids.tasks } } }), 0);
  assert.equal(await prisma.booking.count({ where: { id: { in: ids.bookings } } }), 0);
  assert.equal(await prisma.room.count({ where: { id: { in: ids.rooms } } }), 0);
  assert.equal(await prisma.user.count({ where: { id: { in: ids.users } } }), 0);
  await prisma.$disconnect();
});

liveTest("Phase 9.4E PATCH and checkout coordination serialize without stale writes", async () => {
  ids.roomType = (await prisma.roomType.create({ data: {
    name: `${prefix}_TYPE`, capacity: 2, basePrice: "100.00",
  } })).id;
  const staffA = await makeStaff("A");
  const staffB = await makeStaff("B");

  const statusRoom = await makeRoom("STATUS");
  const statusTask = await makeTask(statusRoom);
  await Promise.all([
    updateHousekeepingTask(prisma, { id: statusTask.id, input: { status: "IN_PROGRESS" }, authenticatedUserId: null, now: now() }),
    updateHousekeepingTask(prisma, { id: statusTask.id, input: { status: "DONE" }, authenticatedUserId: null, now: now() }),
  ]);
  let persisted = await prisma.housekeepingTask.findUnique({ where: { id: statusTask.id } });
  assert.ok(["IN_PROGRESS", "DONE"].includes(persisted.status));
  assert.ok(persisted.startedAt);
  assert.ok(persisted.completedAt);
  assert.equal((await prisma.room.findUnique({ where: { id: statusRoom.id } })).status, "VACANT_CLEAN");

  const noteRoom = await makeRoom("NOTE");
  const noteTask = await makeTask(noteRoom);
  await Promise.all([
    updateHousekeepingTask(prisma, { id: noteTask.id, input: { note: "preserved" }, authenticatedUserId: null }),
    updateHousekeepingTask(prisma, { id: noteTask.id, input: { status: "DONE" }, authenticatedUserId: null }),
  ]);
  persisted = await prisma.housekeepingTask.findUnique({ where: { id: noteTask.id } });
  assert.equal(persisted.note, "preserved");
  assert.equal(persisted.status, "DONE");

  const assigneeRoom = await makeRoom("ASSIGNEE");
  const assigneeTask = await makeTask(assigneeRoom);
  await Promise.all([
    updateHousekeepingTask(prisma, { id: assigneeTask.id, input: { staffId: staffA.staff.id }, authenticatedUserId: null }),
    updateHousekeepingTask(prisma, { id: assigneeTask.id, input: { staffId: staffB.staff.id }, authenticatedUserId: null }),
  ]);
  persisted = await prisma.housekeepingTask.findUnique({ where: { id: assigneeTask.id } });
  assert.ok([staffA.staff.id, staffB.staff.id].includes(persisted.staffId));

  const mixedRoom = await makeRoom("MIXED");
  const mixedTask = await makeTask(mixedRoom);
  await Promise.all([
    updateHousekeepingTask(prisma, { id: mixedTask.id, input: { staffId: staffA.staff.id }, authenticatedUserId: null }),
    updateHousekeepingTask(prisma, { id: mixedTask.id, input: { status: "DONE" }, authenticatedUserId: null }),
  ]);
  persisted = await prisma.housekeepingTask.findUnique({ where: { id: mixedTask.id } });
  assert.equal(persisted.staffId, staffA.staff.id);
  assert.equal(persisted.status, "DONE");

  const claimRoom = await makeRoom("CLAIM");
  const claimTask = await makeTask(claimRoom);
  await Promise.all([
    updateHousekeepingTask(prisma, { id: claimTask.id, input: { note: "A" }, authenticatedUserId: staffA.id }),
    updateHousekeepingTask(prisma, { id: claimTask.id, input: { note: "B" }, authenticatedUserId: staffB.id }),
  ]);
  persisted = await prisma.housekeepingTask.findUnique({ where: { id: claimTask.id } });
  assert.ok([staffA.staff.id, staffB.staff.id].includes(persisted.staffId));

  const completionFirst = await checkoutFixture("COMPLETION_FIRST");
  let releaseCompletion;
  const completionHeld = new Promise((resolve) => { releaseCompletion = resolve; });
  let completionLocked;
  const completionReady = new Promise((resolve) => { completionLocked = resolve; });
  const completion = prisma.$transaction(async (tx) => {
    const result = await updateHousekeepingTaskInTransaction(tx, {
      locator: { id: completionFirst.inspection.id, roomId: completionFirst.room.id, bookingId: completionFirst.booking.id },
      input: { status: "DONE" }, authenticatedUserId: null, now: now(),
    });
    completionLocked();
    await completionHeld;
    return result;
  });
  await completionReady;
  const checkoutAfter = checkOutBooking(prisma, completionFirst.booking.id, now());
  releaseCompletion();
  await completion;
  assert.equal((await checkoutAfter).status, "CHECKED_OUT");

  const checkoutFirst = await checkoutFixture("CHECKOUT_FIRST");
  await assert.rejects(checkOutBooking(prisma, checkoutFirst.booking.id, now()), {
    code: "INSPECTION_TASK_REQUIRED_FOR_CHECKOUT",
  });
  await updateHousekeepingTask(prisma, {
    id: checkoutFirst.inspection.id, input: { status: "DONE" }, authenticatedUserId: null,
  });
  assert.equal((await prisma.housekeepingTask.findUnique({ where: { id: checkoutFirst.inspection.id } })).status, "DONE");

  const backward = await checkoutFixture("BACKWARD");
  await updateHousekeepingTask(prisma, {
    id: backward.inspection.id, input: { status: "DONE" }, authenticatedUserId: null,
  });
  await updateHousekeepingTask(prisma, {
    id: backward.inspection.id, input: { status: "IN_PROGRESS" }, authenticatedUserId: null,
  });
  await assert.rejects(checkOutBooking(prisma, backward.booking.id, now()), {
    code: "INSPECTION_TASK_REQUIRED_FOR_CHECKOUT",
  });

  const late = await checkoutFixture("LATE");
  await updateHousekeepingTask(prisma, {
    id: late.inspection.id, input: { status: "DONE" }, authenticatedUserId: null,
  });
  await checkOutBooking(prisma, late.booking.id, now());
  await updateHousekeepingTask(prisma, {
    id: late.inspection.id, input: { status: "IN_PROGRESS" }, authenticatedUserId: null,
  });
  assert.equal((await prisma.housekeepingTask.findUnique({ where: { id: late.inspection.id } })).status, "IN_PROGRESS");
});
