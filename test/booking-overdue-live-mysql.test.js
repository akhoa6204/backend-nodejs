import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import { runBookingOverdueSweep, resetBookingOverdueSchedulerForTests } from "../src/jobs/booking-overdue.job.js";
import { cancelBooking } from "../src/services/booking/cancel.service.js";
import { checkInBooking } from "../src/services/booking/stay.service.js";
import { resolveOverdueBookingNoShow } from "../src/services/booking/no-show.service.js";

const live = process.env.RUN_LIVE_MYSQL_BOOKING_OVERDUE === "1";
const liveTest = (name, fn) => test(name, { skip: !live }, fn);
const fixtures = [];

async function createFixture() {
  const token = randomUUID().replaceAll("-", "");
  const user = await prisma.user.create({
    data: {
      fullName: "Phase 18.3 Operator",
      email: `p183-${token}@example.invalid`,
      phone: `09${token.replace(/\D/g, "").padEnd(8, "0").slice(0, 8)}`,
      passwordHash: "not-used",
      type: "STAFF",
      isActive: true,
    },
  });
  const roomType = await prisma.roomType.create({
    data: { name: `P183-${token}`, capacity: 2, basePrice: "10000.00" },
  });
  const room = await prisma.room.create({
    data: { name: `P183R-${token.slice(0, 12)}`, roomTypeId: roomType.id },
  });
  const booking = await prisma.booking.create({
    data: {
      bookingCode: `P183B${token}`,
      roomId: room.id,
      checkIn: new Date("2026-08-01T00:00:00.000Z"),
      checkOut: new Date("2026-08-02T00:00:00.000Z"),
      fullName: "Phase 18.3 Verification",
      phone: "0900000000",
      status: "CONFIRMED",
    },
  });
  const invoice = await prisma.invoice.create({
    data: {
      invoiceCode: `P183I${token}`,
      bookingId: booking.id,
      subtotal: "10000.00",
      paidAmount: "10000.00",
      remainingAmount: "0.00",
      status: "ACTIVE",
    },
  });
  await prisma.payment.create({
    data: {
      invoiceId: invoice.id,
      amount: "10000.00",
      method: "CASH",
      type: "DEPOSIT",
      status: "SUCCESS",
    },
  });
  fixtures.push({ bookingId: booking.id, roomId: room.id, roomTypeId: roomType.id, userId: user.id });
  return { booking, invoice, user };
}

test.after(async () => {
  if (!live) return;
  resetBookingOverdueSchedulerForTests();
  for (const ids of fixtures.reverse()) {
    await prisma.booking.deleteMany({ where: { id: ids.bookingId } });
    await prisma.room.deleteMany({ where: { id: ids.roomId } });
    await prisma.roomType.deleteMany({ where: { id: ids.roomTypeId } });
    await prisma.user.deleteMany({ where: { id: ids.userId } });
  }
  await prisma.$disconnect();
});

liveTest("migration enum/index exist and eligible paid Booking becomes OVERDUE only", async () => {
  const columns = await prisma.$queryRawUnsafe("SHOW COLUMNS FROM Booking LIKE 'status'");
  const indexes = await prisma.$queryRawUnsafe("SHOW INDEX FROM Booking WHERE Key_name = 'Booking_status_check_out_idx'");
  assert.match(columns[0].Type, /OVERDUE/);
  assert.equal(columns[0].Null, "NO");
  assert.equal(columns[0].Default, "PENDING");
  assert.equal(indexes.length, 2);

  const fixture = await createFixture();
  const beforeInvoice = await prisma.invoice.findUnique({ where: { id: fixture.invoice.id } });
  const summary = await runBookingOverdueSweep({
    client: prisma,
    now: new Date("2026-09-06T05:01:00.000Z"),
    logger: { info() {}, error() {} },
  });
  assert.ok(summary.transitioned >= 1);
  assert.equal((await prisma.booking.findUnique({ where: { id: fixture.booking.id } })).status, "OVERDUE");
  const afterInvoice = await prisma.invoice.findUnique({ where: { id: fixture.invoice.id } });
  assert.equal(afterInvoice.status, beforeInvoice.status);
  assert.equal(afterInvoice.paidAmount.toString(), beforeInvoice.paidAmount.toString());
  assert.equal(afterInvoice.remainingAmount.toString(), beforeInvoice.remainingAmount.toString());
});

liveTest("scheduler and staff cancellation serialize without stale OVERDUE overwrite", async () => {
  const fixture = await createFixture();
  const results = await Promise.allSettled([
    runBookingOverdueSweep({
      client: prisma,
      now: new Date("2026-09-06T05:01:00.000Z"),
      logger: { info() {}, error() {} },
    }),
    cancelBooking(prisma, {
      bookingId: fixture.booking.id,
      actorId: fixture.user.id,
      body: { reason: "Phase 18.3 race" },
      staffCancel: true,
    }),
  ]);
  assert.equal(results.every(({ status }) => status === "fulfilled"), true);
  assert.equal((await prisma.booking.findUnique({ where: { id: fixture.booking.id } })).status, "CANCELLED");
});

liveTest("scheduler and check-in serialize to deterministic CHECKED_IN", async () => {
  const fixture = await createFixture();
  const results = await Promise.allSettled([
    runBookingOverdueSweep({
      client: prisma,
      now: new Date("2026-09-06T05:01:00.000Z"),
      logger: { info() {}, error() {} },
    }),
    checkInBooking(prisma, fixture.booking.id),
  ]);
  assert.equal(results.every(({ status }) => status === "fulfilled"), true);
  assert.equal((await prisma.booking.findUnique({ where: { id: fixture.booking.id } })).status, "CHECKED_IN");
});

liveTest("two manual no-show attempts serialize to one transition", async () => {
  const fixture = await createFixture();
  await prisma.booking.update({ where: { id: fixture.booking.id }, data: { status: "OVERDUE" } });
  const results = await Promise.allSettled([
    resolveOverdueBookingNoShow(prisma, fixture.booking.id),
    resolveOverdueBookingNoShow(prisma, fixture.booking.id),
  ]);
  assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(results.filter(({ status }) => status === "rejected").length, 1);
  assert.equal((await prisma.booking.findUnique({ where: { id: fixture.booking.id } })).status, "NO_SHOW");
  assert.equal(await prisma.housekeepingTask.count({ where: { bookingId: fixture.booking.id } }), 0);
});

liveTest("manual no-show rolls back when its final authoritative read fails", async () => {
  const fixture = await createFixture();
  await prisma.booking.update({ where: { id: fixture.booking.id }, data: { status: "OVERDUE" } });
  const client = {
    $transaction: (callback) => prisma.$transaction(async (tx) => {
      let reads = 0;
      return callback({
        $queryRaw: tx.$queryRaw.bind(tx),
        booking: {
          findUnique: async (args) => {
            reads += 1;
            if (reads === 2) throw new Error("forced final read failure");
            return tx.booking.findUnique(args);
          },
          updateMany: tx.booking.updateMany.bind(tx.booking),
        },
      });
    }),
  };
  await assert.rejects(resolveOverdueBookingNoShow(client, fixture.booking.id), /forced final read failure/);
  assert.equal((await prisma.booking.findUnique({ where: { id: fixture.booking.id } })).status, "OVERDUE");
});
