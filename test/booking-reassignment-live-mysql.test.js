import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

import { reassignBookingRoom } from "../src/services/booking/reassign.service.js";

const live = process.env.RUN_LIVE_MYSQL_BOOKING_REASSIGNMENT === "1";

test("live MySQL serializes opposite-direction and same-target reassignment", { skip: !live }, async () => {
  const prisma = new PrismaClient();
  const token = randomUUID().replaceAll("-", "");
  const roomTypeIds = [];
  const roomIds = [];
  const bookingIds = [];
  const makeRoomType = async (label) => {
    const row = await prisma.roomType.create({ data: {
      name: `P1914F_${label}_${token}`,
      capacity: 2,
      basePrice: "10000.00",
    } });
    roomTypeIds.push(row.id);
    return row;
  };
  const makeRoom = async (roomTypeId, label) => {
    const row = await prisma.room.create({ data: {
      name: `P1914F_${label}_${token.slice(0, 8)}`,
      roomTypeId,
      status: "VACANT_CLEAN",
    } });
    roomIds.push(row.id);
    return row;
  };
  const makeBooking = async (roomId, label) => {
    const row = await prisma.booking.create({ data: {
      bookingCode: `P1914F_${label}_${token}`,
      roomId,
      checkIn: new Date("2026-10-10T00:00:00.000Z"),
      checkOut: new Date("2026-10-12T00:00:00.000Z"),
      fullName: "Phase 19.14F Fixture",
      phone: "0900000000",
      status: "PENDING",
    } });
    bookingIds.push(row.id);
    return row;
  };

  try {
    const typeA = await makeRoomType("TYPE_A");
    const typeB = await makeRoomType("TYPE_B");
    const room10 = await makeRoom(typeA.id, "ROOM_10");
    const room20 = await makeRoom(typeA.id, "ROOM_20");
    const oppositeA = await makeBooking(room10.id, "OPPOSITE_A");
    const oppositeB = await makeBooking(room20.id, "OPPOSITE_B");

    const opposite = await Promise.allSettled([
      reassignBookingRoom(prisma, { bookingId: oppositeA.id, body: { roomId: room20.id } }),
      reassignBookingRoom(prisma, { bookingId: oppositeB.id, body: { roomId: room10.id } }),
    ]);
    assert.equal(opposite.every(({ status }) => status === "rejected"), true);
    assert.deepEqual(
      (await prisma.booking.findMany({
        where: { id: { in: [oppositeA.id, oppositeB.id] } },
        orderBy: { id: "asc" },
        select: { roomId: true },
      })).map(({ roomId }) => roomId),
      [room10.id, room20.id],
    );

    const sourceA = await makeRoom(typeA.id, "SOURCE_A");
    const sourceB = await makeRoom(typeA.id, "SOURCE_B");
    const sharedTarget = await makeRoom(typeB.id, "SHARED_TARGET");
    const contenderA = await makeBooking(sourceA.id, "CONTENDER_A");
    const contenderB = await makeBooking(sourceB.id, "CONTENDER_B");
    const competing = await Promise.allSettled([
      reassignBookingRoom(prisma, { bookingId: contenderA.id, body: { roomId: sharedTarget.id } }),
      reassignBookingRoom(prisma, { bookingId: contenderB.id, body: { roomId: sharedTarget.id } }),
    ]);
    assert.equal(competing.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(competing.filter(({ status }) => status === "rejected").length, 1);
    assert.equal(await prisma.booking.count({
      where: {
        id: { in: [contenderA.id, contenderB.id] },
        roomId: sharedTarget.id,
      },
    }), 1);
  } finally {
    await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
    await prisma.room.deleteMany({ where: { id: { in: roomIds } } });
    await prisma.roomType.deleteMany({ where: { id: { in: roomTypeIds } } });
    await prisma.$disconnect();
  }
});
