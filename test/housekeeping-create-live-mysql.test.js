import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import {
  createHousekeepingTask,
  housekeepingHotelClock,
} from "../src/services/housekeeping.service.js";

const LIVE = process.env.RUN_LIVE_MYSQL_HOUSEKEEPING === "1";
const liveTest = (name, fn) => test(name, { skip: !LIVE }, fn);
const token = randomUUID().replaceAll("-", "");
const prefix = `P94C_${token}`;
const ids = { tasks: [], bookings: [], rooms: [], assignments: [], users: [], shifts: [], roomType: null };

async function room(label) {
  const value = await prisma.room.create({
    data: { name: `${prefix}_${label}`, roomTypeId: ids.roomType, status: "VACANT_CLEAN" },
  });
  ids.rooms.push(value.id);
  return value;
}

async function booking(value, label) {
  const result = await prisma.booking.create({
    data: {
      bookingCode: `${prefix}_${label}`,
      roomId: value.id,
      checkIn: new Date("2026-10-01T00:00:00.000Z"),
      checkOut: new Date("2026-10-02T00:00:00.000Z"),
      fullName: "Phase 9.4C fixture",
      phone: "0000000000",
      status: "CONFIRMED",
    },
  });
  ids.bookings.push(result.id);
  return result;
}

function oneSuccessOneConflict(results) {
  assert.equal(results.filter((value) => value.status === "fulfilled").length, 1);
  const failure = results.find((value) => value.status === "rejected");
  assert.equal(failure.reason.code, "TASK_CONFLICT");
}

test.after(async () => {
  if (!LIVE) return;
  await prisma.housekeepingTask.deleteMany({ where: { roomId: { in: ids.rooms } } });
  await prisma.staffShiftAssignment.deleteMany({ where: { id: { in: ids.assignments } } });
  await prisma.booking.deleteMany({ where: { id: { in: ids.bookings } } });
  await prisma.room.deleteMany({ where: { id: { in: ids.rooms } } });
  await prisma.shift.deleteMany({ where: { id: { in: ids.shifts } } });
  await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
  if (ids.roomType) await prisma.roomType.deleteMany({ where: { id: ids.roomType } });

  assert.equal(await prisma.housekeepingTask.count({ where: { roomId: { in: ids.rooms } } }), 0);
  assert.equal(await prisma.booking.count({ where: { id: { in: ids.bookings } } }), 0);
  assert.equal(await prisma.room.count({ where: { id: { in: ids.rooms } } }), 0);
  assert.equal(await prisma.staff.count({ where: { userId: { in: ids.users } } }), 0);
  assert.equal(await prisma.user.count({ where: { id: { in: ids.users } } }), 0);
  assert.equal(await prisma.staffShiftAssignment.count({ where: { id: { in: ids.assignments } } }), 0);
  await prisma.$disconnect();
});

liveTest("Phase 9.4C live MySQL locking preserves duplicate semantics and assignment", async () => {
  const now = new Date();
  ids.roomType = (await prisma.roomType.create({
    data: { name: `${prefix}_TYPE`, capacity: 2, basePrice: "100.00" },
  })).id;

  const duplicateRoom = await room("DUPLICATE");
  const sameCleaning = await Promise.allSettled([
    createHousekeepingTask(prisma, { roomId: duplicateRoom.id, bookingId: null, type: "CLEANING" }, now),
    createHousekeepingTask(prisma, { roomId: duplicateRoom.id, bookingId: null, type: "CLEANING" }, now),
  ]);
  oneSuccessOneConflict(sameCleaning);
  assert.equal(await prisma.housekeepingTask.count({ where: {
    roomId: duplicateRoom.id, type: "CLEANING", status: { in: ["PENDING", "IN_PROGRESS"] },
  } }), 1);

  const inspectionRoom = await room("INSPECTION");
  const inspectionBooking = await booking(inspectionRoom, "INSPECTION_BOOKING");
  const sameInspection = await Promise.allSettled([
    createHousekeepingTask(prisma, { roomId: inspectionRoom.id, bookingId: inspectionBooking.id, type: "INSPECTION" }, now),
    createHousekeepingTask(prisma, { roomId: inspectionRoom.id, bookingId: inspectionBooking.id, type: "INSPECTION" }, now),
  ]);
  oneSuccessOneConflict(sameInspection);
  assert.equal(await prisma.housekeepingTask.count({ where: {
    roomId: inspectionRoom.id, bookingId: inspectionBooking.id, type: "INSPECTION",
    status: { in: ["PENDING", "IN_PROGRESS"] },
  } }), 1);

  const linkedFirstRoom = await room("LINKED_FIRST");
  const linkedFirstBooking = await booking(linkedFirstRoom, "LINKED_FIRST_BOOKING");
  await createHousekeepingTask(prisma, {
    roomId: linkedFirstRoom.id, bookingId: linkedFirstBooking.id, type: "CLEANING",
  }, now);
  const unlinkedAttempts = await Promise.allSettled([
    createHousekeepingTask(prisma, {
      roomId: linkedFirstRoom.id, bookingId: null, type: "CLEANING",
    }, now),
    createHousekeepingTask(prisma, {
      roomId: linkedFirstRoom.id, bookingId: null, type: "CLEANING",
    }, now),
  ]);
  assert.equal(unlinkedAttempts.every((value) =>
    value.status === "rejected" && value.reason.code === "TASK_CONFLICT"), true);

  const unlinkedFirstRoom = await room("UNLINKED_FIRST");
  const unlinkedFirstBooking = await booking(unlinkedFirstRoom, "UNLINKED_FIRST_BOOKING");
  await createHousekeepingTask(prisma, {
    roomId: unlinkedFirstRoom.id, bookingId: null, type: "CLEANING",
  }, now);
  await createHousekeepingTask(prisma, {
    roomId: unlinkedFirstRoom.id, bookingId: unlinkedFirstBooking.id, type: "CLEANING",
  }, now);
  assert.equal(await prisma.housekeepingTask.count({ where: {
    roomId: unlinkedFirstRoom.id, type: "CLEANING", status: { in: ["PENDING", "IN_PROGRESS"] },
  } }), 2);

  const completedRoom = await room("COMPLETED");
  const completed = await createHousekeepingTask(prisma, {
    roomId: completedRoom.id, bookingId: null, type: "CLEANING",
  }, now);
  await prisma.housekeepingTask.update({ where: { id: completed.id }, data: { status: "DONE" } });
  await createHousekeepingTask(prisma, {
    roomId: completedRoom.id, bookingId: null, type: "CLEANING",
  }, now);
  assert.equal(await prisma.housekeepingTask.count({ where: { roomId: completedRoom.id, type: "CLEANING" } }), 2);

  const unassignedRoom = await room("UNASSIGNED");
  const unassigned = await createHousekeepingTask(prisma, {
    roomId: unassignedRoom.id, bookingId: null, type: "CLEANING",
  }, now);
  assert.equal(unassigned.staffId, null);

  const staff = [];
  for (const suffix of ["A", "B"]) {
    const user = await prisma.user.create({
      data: {
        fullName: `${prefix} Staff ${suffix}`,
        email: `${prefix.toLowerCase()}-${suffix.toLowerCase()}@example.invalid`,
        passwordHash: "not-a-login-account",
        type: "STAFF",
        staff: { create: { position: "HOUSEKEEPING" } },
      },
      include: { staff: true },
    });
    ids.users.push(user.id);
    staff.push(user.staff);
  }
  staff.sort((left, right) => left.id - right.id);
  const shift = await prisma.shift.create({
    data: {
      code: `${prefix}_SHIFT`, name: "Phase 9.4C full-day normal shift",
      startTime: new Date("1970-01-01T00:00:00.000Z"),
      endTime: new Date("1970-01-01T23:59:59.000Z"),
    },
  });
  ids.shifts.push(shift.id);
  const { workDate } = housekeepingHotelClock(now);
  for (const candidate of staff) {
    const assignment = await prisma.staffShiftAssignment.create({
      data: { staffId: candidate.id, shiftId: shift.id, workDate, position: "HOUSEKEEPING" },
    });
    ids.assignments.push(assignment.id);
  }

  const assignmentRoomA = await room("ASSIGN_A");
  const assignmentRoomB = await room("ASSIGN_B");
  const assigned = await Promise.all([
    createHousekeepingTask(prisma, { roomId: assignmentRoomA.id, bookingId: null, type: "CLEANING" }, now),
    createHousekeepingTask(prisma, { roomId: assignmentRoomB.id, bookingId: null, type: "CLEANING" }, now),
  ]);
  assert.deepEqual(assigned.map((task) => task.staffId).sort((a, b) => a - b), staff.map((value) => value.id));

  const explicitRoom = await room("EXPLICIT");
  const explicit = await createHousekeepingTask(prisma, {
    roomId: explicitRoom.id, bookingId: null, type: "CLEANING", staffId: staff[0].id,
  }, now);
  assert.equal(explicit.staffId, staff[0].id);

  const fixtureTasks = await prisma.housekeepingTask.findMany({
    where: { roomId: { in: ids.rooms } }, select: { id: true, roomId: true, bookingId: true, type: true, status: true },
  });
  ids.tasks.push(...fixtureTasks.map((task) => task.id));
  const disallowedDuplicates = fixtureTasks.filter((task, index, all) => task.status !== "DONE"
    && all.some((other, otherIndex) => otherIndex < index && other.status !== "DONE"
      && other.roomId === task.roomId && other.type === task.type
      && (task.bookingId == null || other.bookingId === task.bookingId)));
  assert.equal(disallowedDuplicates.length, 0);
});
