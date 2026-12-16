import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import { runBookingNoShowSweep } from "../src/jobs/booking-no-show.job.js";
import { runPaymentExpirationSweep } from "../src/jobs/payment-expiration.job.js";
import { reconcileSePayPayment } from "../src/services/payment/reconciliation.service.js";
import { updatePaymentStatus } from "../src/services/payment/payment.service.js";
import { assertSePayTransferCheckoutEligible } from "../src/services/payment/initiation.service.js";

const live = process.env.RUN_LIVE_MYSQL_PAYMENT_EXPIRATION === "1";
const liveTest = (name, fn) => test(name, { skip: !live }, fn);
const fixtureIds = [];
const accountNumber = "phase-7-9-isolated-account";

async function fixture({
  bookingStatus = "PENDING",
  bookingCreatedAt = new Date(Date.now() - 60 * 60_000),
  payments = [{ type: "DEPOSIT", status: "PENDING", expiredAt: new Date(Date.now() - 60_000) }],
} = {}) {
  const token = randomUUID().replaceAll("-", "");
  const roomType = await prisma.roomType.create({
    data: {
      name: `P79-${token}`,
      capacity: 2,
      description: "Phase 7.9 isolated live fixture",
      basePrice: "100.00",
    },
  });
  const room = await prisma.room.create({
    data: { name: `P79R-${token.slice(0, 12)}`, roomTypeId: roomType.id },
  });
  const booking = await prisma.booking.create({
    data: {
      bookingCode: `P79B${token}`,
      roomId: room.id,
      status: bookingStatus,
      createdAt: bookingCreatedAt,
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-11T00:00:00.000Z"),
      fullName: "Phase 7.9 Verification",
      phone: "0900000000",
      email: "phase-7-9@example.invalid",
    },
  });
  const invoice = await prisma.invoice.create({
    data: {
      invoiceCode: `P79I${token}`,
      bookingId: booking.id,
      subtotal: "100.00",
      remainingAmount: "100.00",
      items: {
        create: {
          type: "ROOM",
          description: "Phase 7.9 verification",
          quantity: 1,
          unitPrice: "100.00",
          totalPrice: "100.00",
        },
      },
      payments: {
        create: payments.map((payment) => ({
          amount: "100.00",
          method: "TRANSFER",
          ...payment,
        })),
      },
    },
    include: { payments: true },
  });
  fixtureIds.push({ bookingId: booking.id, roomId: room.id, roomTypeId: roomType.id });
  return { booking, invoice, payments: invoice.payments };
}

async function state(value) {
  return {
    booking: await prisma.booking.findUnique({ where: { id: value.booking.id } }),
    invoice: await prisma.invoice.findUnique({ where: { id: value.invoice.id } }),
    payments: await prisma.payment.findMany({
      where: { invoiceId: value.invoice.id },
      orderBy: { id: "asc" },
    }),
  };
}

test.after(async () => {
  if (!live) return;
  for (const ids of fixtureIds.reverse()) {
    const payments = await prisma.payment.findMany({
      where: { invoice: { bookingId: ids.bookingId } },
      select: { id: true },
    });
    if (payments.length) {
      await prisma.providerEvent.deleteMany({
        where: { paymentId: { in: payments.map(({ id }) => id) } },
      });
    }
    await prisma.booking.deleteMany({ where: { id: ids.bookingId } });
    await prisma.room.deleteMany({ where: { id: ids.roomId } });
    await prisma.roomType.deleteMany({ where: { id: ids.roomTypeId } });
  }
  await prisma.$disconnect();
});

liveTest("live expiration changes only due collection Payment", async () => {
  const due = await fixture();
  const future = await fixture({
    payments: [{ type: "ROOM_PAYMENT", status: "PENDING", expiredAt: new Date(Date.now() + 60 * 60_000) }],
  });
  const refund = await fixture({
    payments: [{ type: "REFUND", status: "PENDING", expiredAt: new Date(Date.now() - 60_000) }],
  });
  const before = await state(due);
  const emitted = [];
  await runPaymentExpirationSweep({
    logger: {
      info: (data) => emitted.push(data),
      error() {},
      debug() {},
    },
  });
  const after = await state(due);
  assert.equal(after.payments[0].status, "FAILED");
  assert.equal(after.booking.status, before.booking.status);
  assert.equal(after.invoice.status, before.invoice.status);
  assert.equal(after.invoice.paidAmount.toString(), before.invoice.paidAmount.toString());
  assert.equal((await state(future)).payments[0].status, "PENDING");
  assert.equal((await state(refund)).payments[0].status, "PENDING");
  assert.equal(emitted.length, 1);
  assert.deepEqual(Object.keys(emitted[0]).sort(), ["invoiceId", "paymentId", "status"]);
  assert.equal(emitted[0].status, "FAILED");
});

liveTest("live webhook and expiration races serialize without resurrection", async () => {
  for (let iteration = 0; iteration < 6; iteration += 1) {
    const value = await fixture();
    const payment = value.payments[0];
    const event = {
      paymentId: payment.id,
      providerTransactionId: `${Date.now()}${iteration}`,
      accountNumber,
      amount: 100,
    };
    const results = await Promise.allSettled([
      runPaymentExpirationSweep({ logger: { info() {}, error() {}, debug() {} } }),
      reconcileSePayPayment(prisma, event, {
        expectedAccountNumber: accountNumber,
        sendConfirmationEmail: async () => ({ outcome: "TEST_DOUBLE" }),
      }),
    ]);
    assert.ok(results.every((result) => result.status === "fulfilled"));
    const persisted = await state(value);
    assert.ok(["SUCCESS", "FAILED"].includes(persisted.payments[0].status));
    if (persisted.payments[0].status === "SUCCESS") {
      assert.equal(persisted.booking.status, "CONFIRMED");
      assert.equal(persisted.invoice.paidAmount.toString(), "100");
    } else {
      assert.equal(persisted.booking.status, "PENDING");
      assert.equal(persisted.invoice.paidAmount.toString(), "0");
    }
  }
});

liveTest("live admin SUCCESS/FAILED and expiration serialize consistently", async () => {
  for (const requestedStatus of ["SUCCESS", "FAILED"]) {
    const value = await fixture();
    const results = await Promise.allSettled([
      runPaymentExpirationSweep({ logger: { info() {}, error() {}, debug() {} } }),
      updatePaymentStatus(prisma, value.payments[0].id, requestedStatus, {
        sendConfirmationEmail: async () => ({ outcome: "TEST_DOUBLE" }),
      }),
    ]);
    assert.ok(results.every((result) => result.status === "fulfilled" || result.reason?.code === "PAYMENT_INVALID_STATUS"));
    const persisted = await state(value);
    assert.ok(["SUCCESS", "FAILED"].includes(persisted.payments[0].status));
    if (persisted.payments[0].status === "SUCCESS") {
      assert.equal(persisted.booking.status, "CONFIRMED");
      assert.equal(persisted.invoice.paidAmount.toString(), "100");
    } else {
      assert.equal(persisted.invoice.paidAmount.toString(), "0");
    }
  }
});

liveTest("live Booking grace honors FAILED, unexpired PENDING, and SUCCESS", async () => {
  const failed = await fixture({ payments: [{ type: "DEPOSIT", status: "FAILED", expiredAt: new Date(Date.now() - 60_000) }] });
  const pending = await fixture({ payments: [{ type: "DEPOSIT", status: "PENDING", expiredAt: new Date(Date.now() + 60 * 60_000) }] });
  const success = await fixture({ payments: [{ type: "DEPOSIT", status: "SUCCESS", expiredAt: new Date(Date.now() - 60_000), paidAt: new Date() }] });
  await runBookingNoShowSweep({ graceMinutes: 15, logger: { info() {}, error() {} } });
  assert.equal((await state(failed)).booking.status, "NO_SHOW");
  assert.equal((await state(pending)).booking.status, "PENDING");
  assert.equal((await state(success)).booking.status, "PENDING");
});

liveTest("live persisted QR eligibility matches Payment lifecycle", async () => {
  const value = await fixture({
    payments: [
      { type: "DEPOSIT", status: "PENDING", expiredAt: new Date(Date.now() + 60_000) },
      { type: "DEPOSIT", status: "PENDING", expiredAt: new Date(Date.now() - 60_000) },
      { type: "DEPOSIT", status: "FAILED", expiredAt: new Date(Date.now() - 60_000) },
      { type: "DEPOSIT", status: "SUCCESS", expiredAt: new Date(Date.now() - 60_000), paidAt: new Date() },
      { type: "REFUND", status: "PENDING", expiredAt: null },
    ],
  });
  const persisted = await prisma.payment.findMany({
    where: { invoiceId: value.invoice.id },
    include: { invoice: { select: { id: true } } },
    orderBy: { id: "asc" },
  });
  assert.doesNotThrow(() => assertSePayTransferCheckoutEligible(persisted[0]));
  for (const payment of persisted.slice(1)) {
    assert.throws(() => assertSePayTransferCheckoutEligible(payment));
  }
});
