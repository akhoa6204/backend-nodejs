import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";
import { PrismaClient } from "@prisma/client";

import { createReviewWriteHandlers } from "../src/controllers/review.controller.js";
import {
  createOwnedReview,
  createOwnedReviewInTransaction,
  parseReviewCreateBody,
} from "../src/services/review.service.js";

const LIVE = process.env.RUN_LIVE_MYSQL_REVIEW === "1";
const liveTest = (name, fn) => test(name, { skip: !LIVE }, fn);
const prisma = new PrismaClient();
const locker = new PrismaClient();
const prefix = `PHASE134_${randomUUID().replaceAll("-", "")}`;
const ids = { bookings: [], rooms: [], user: null, roomType: null };
const body = {
  overall: 5,
  amenities: 4,
  cleanliness: 5,
  comfort: 4,
  locationScore: 5,
  valueForMoney: 4,
  hygiene: 5,
  comment: "Phase 13.4 live fixture",
};
const input = parseReviewCreateBody(body);

function gate() {
  let open;
  return { promise: new Promise((resolve) => { open = resolve; }), open };
}

async function makeBooking(label, status = "CHECKED_OUT") {
  const room = await prisma.room.create({ data: {
    name: `${prefix}_${label}_ROOM`, roomTypeId: ids.roomType, status: "VACANT_CLEAN",
  } });
  ids.rooms.push(room.id);
  const booking = await prisma.booking.create({ data: {
    bookingCode: `${prefix}_${label}_BOOK`, customerId: ids.customer,
    roomId: room.id, checkIn: new Date("2026-10-01T00:00:00.000Z"),
    checkOut: new Date("2026-10-02T00:00:00.000Z"), fullName: "Phase 13.4",
    phone: "0000000000", status,
  } });
  ids.bookings.push(booking.id);
  return booking;
}

async function withHttp() {
  const handlers = createReviewWriteHandlers(prisma, { error() {} });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: ids.user }; next(); });
  app.post("/api/bookings/:bookingId/review", handlers.create);
  const server = await new Promise((resolve) => {
    const value = app.listen(0, "127.0.0.1", () => resolve(value));
  });
  const address = server.address();
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function post(url, payload = body) {
  const response = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json() };
}

test.before(async () => {
  if (!LIVE) return;
  const user = await prisma.user.create({ data: {
    fullName: "Phase 13.4 Customer", email: `${prefix.toLowerCase()}@example.test`,
    passwordHash: "not-a-runtime-credential", type: "CUSTOMER", customer: { create: {} },
  }, include: { customer: true } });
  ids.user = user.id;
  ids.customer = user.customer.id;
  ids.roomType = (await prisma.roomType.create({ data: {
    name: `${prefix}_TYPE`, capacity: 2, basePrice: "100.00",
  } })).id;
});

test.after(async () => {
  if (!LIVE) return;
  await prisma.review.deleteMany({ where: { bookingId: { in: ids.bookings } } });
  await prisma.booking.deleteMany({ where: { id: { in: ids.bookings } } });
  await prisma.room.deleteMany({ where: { id: { in: ids.rooms } } });
  if (ids.roomType) await prisma.roomType.deleteMany({ where: { id: ids.roomType } });
  if (ids.user) await prisma.user.deleteMany({ where: { id: ids.user } });
  assert.equal(await prisma.review.count({ where: { bookingId: { in: ids.bookings } } }), 0);
  assert.equal(await prisma.booking.count({ where: { id: { in: ids.bookings } } }), 0);
  assert.equal(await prisma.room.count({ where: { id: { in: ids.rooms } } }), 0);
  assert.equal(await prisma.user.count({ where: { id: ids.user } }), 0);
  await Promise.all([prisma.$disconnect(), locker.$disconnect()]);
});

liveTest("Phase 13.4 live MySQL serializes Review create and Booking-state races", async () => {
  const http = await withHttp();
  try {
    // A: repeat the same canonical race to exercise Booking-row serialization.
    for (let iteration = 0; iteration < 4; iteration += 1) {
      const booking = await makeBooking(`CANONICAL_${iteration}`);
      const results = await Promise.all([
        post(`${http.base}/api/bookings/${booking.id}/review`),
        post(`${http.base}/api/bookings/${booking.id}/review`),
      ]);
      assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409]);
      assert.equal(await prisma.review.count({ where: { bookingId: booking.id } }), 1);
    }

    // B: Review owns Booking first; a later controlled mutation waits, then proceeds.
    const createFirst = await makeBooking("CREATE_FIRST");
    const inserted = gate();
    const releaseCreate = gate();
    const creation = prisma.$transaction(async (tx) => {
      const result = await createOwnedReviewInTransaction(tx, {
        userId: ids.user, bookingId: createFirst.id, input,
      });
      inserted.open();
      await releaseCreate.promise;
      return result;
    }, { isolationLevel: "ReadCommitted", timeout: 10000 });
    await inserted.promise;
    let mutationFinished = false;
    const laterMutation = locker.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${createFirst.id} FOR UPDATE`;
      await tx.booking.update({ where: { id: createFirst.id }, data: { status: "CANCELLED" } });
    }, { isolationLevel: "ReadCommitted", timeout: 10000 }).then(() => { mutationFinished = true; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(mutationFinished, false);
    releaseCreate.open();
    await Promise.all([creation, laterMutation]);
    assert.equal(await prisma.review.count({ where: { bookingId: createFirst.id } }), 1);

    // D: mutation owns Booking first; create waits and re-reads the changed state.
    const mutationFirst = await makeBooking("MUTATION_FIRST");
    const changed = gate();
    const releaseMutation = gate();
    const mutation = locker.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${mutationFirst.id} FOR UPDATE`;
      await tx.booking.update({ where: { id: mutationFirst.id }, data: { status: "CANCELLED" } });
      changed.open();
      await releaseMutation.promise;
    }, { isolationLevel: "ReadCommitted", timeout: 10000 });
    await changed.promise;
    let createSettled = false;
    const waitingCreate = createOwnedReview(prisma, {
      userId: ids.user, bookingId: mutationFirst.id, input,
    }).then(() => { createSettled = true; }, (error) => { createSettled = true; throw error; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(createSettled, false);
    releaseMutation.open();
    await mutation;
    await assert.rejects(waitingCreate, { code: "BOOKING_NOT_CHECKED_OUT", status: 409 });
    assert.equal(await prisma.review.count({ where: { bookingId: mutationFirst.id } }), 0);

    // E: a pre-existing row consistently yields domain conflict, never P2002/500.
    const existing = await makeBooking("EXISTING");
    await createOwnedReview(prisma, { userId: ids.user, bookingId: existing.id, input });
    const repeated = await Promise.all([
      post(`${http.base}/api/bookings/${existing.id}/review`),
      post(`${http.base}/api/reviews`, { bookingId: existing.id, ...body }),
    ]);
    assert.deepEqual(repeated.map(({ status }) => status), [409, 409]);
    assert.equal(await prisma.review.count({ where: { bookingId: existing.id } }), 1);

    for (const bookingId of ids.bookings) {
      const booking = await prisma.booking.findUnique({
        where: { id: bookingId }, select: { review: { select: { id: true } } },
      });
      if (bookingId !== mutationFirst.id) assert.equal(Boolean(booking.review), true);
    }
  } finally {
    await http.close();
  }
});
