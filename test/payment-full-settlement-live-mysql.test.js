import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import { reconcileSePayPayment } from "../src/services/payment/reconciliation.service.js";
import { updatePaymentStatus } from "../src/services/payment/payment.service.js";

const live = process.env.RUN_LIVE_MYSQL_PAYMENT_SETTLEMENT === "1";
const liveTest = (name, fn) => test(name, { skip: !live }, fn);
const fixtures = [];
const accountNumber = "phase-18-2-isolated-account";

async function createFixture({ amount = "100.00" } = {}) {
  const token = randomUUID().replaceAll("-", "");
  const roomType = await prisma.roomType.create({
    data: { name: `P182-${token}`, capacity: 2, basePrice: "100.00" },
  });
  const room = await prisma.room.create({
    data: { name: `P182R-${token.slice(0, 12)}`, roomTypeId: roomType.id },
  });
  const booking = await prisma.booking.create({
    data: {
      bookingCode: `P182B${token}`,
      roomId: room.id,
      checkIn: new Date("2044-01-01T00:00:00.000Z"),
      checkOut: new Date("2044-01-02T00:00:00.000Z"),
      fullName: "Phase 18.2 Verification",
      phone: "0900000000",
      email: "phase-18-2@example.invalid",
    },
  });
  const invoice = await prisma.invoice.create({
    data: {
      invoiceCode: `P182I${token}`,
      bookingId: booking.id,
      subtotal: "100.00",
      remainingAmount: "100.00",
      items: { create: { type: "ROOM", quantity: 1, unitPrice: "100.00", totalPrice: "100.00" } },
    },
  });
  const target = await prisma.payment.create({
    data: { invoiceId: invoice.id, amount, method: "TRANSFER", type: "DEPOSIT", status: "PENDING" },
  });
  const firstCompetitor = await prisma.payment.create({
    data: { invoiceId: invoice.id, amount: "100.00", method: "TRANSFER", type: "ROOM_PAYMENT", status: "PENDING" },
  });
  const secondCompetitor = await prisma.payment.create({
    data: { invoiceId: invoice.id, amount: "100.00", method: "CASH", type: "SERVICE_PAYMENT", status: "PENDING" },
  });
  const refund = await prisma.payment.create({
    data: {
      invoiceId: invoice.id,
      originalPaymentId: target.id,
      amount: "10.00",
      method: "CASH",
      type: "REFUND",
      status: "PENDING",
    },
  });
  fixtures.push({ bookingId: booking.id, roomId: room.id, roomTypeId: roomType.id });
  return { booking, invoice, target, firstCompetitor, secondCompetitor, refund };
}

async function paymentStates(invoiceId) {
  return prisma.payment.findMany({ where: { invoiceId }, orderBy: { id: "asc" } });
}

test.after(async () => {
  if (!live) return;
  for (const ids of fixtures.reverse()) {
    await prisma.providerEvent.deleteMany({ where: { payment: { invoice: { bookingId: ids.bookingId } } } });
    await prisma.payment.deleteMany({ where: { type: "REFUND", invoice: { bookingId: ids.bookingId } } });
    await prisma.booking.deleteMany({ where: { id: ids.bookingId } });
    await prisma.room.deleteMany({ where: { id: ids.roomId } });
    await prisma.roomType.deleteMany({ where: { id: ids.roomTypeId } });
  }
  await prisma.$disconnect();
});

liveTest("live manual and SePay full settlement invalidate only competing collections", async () => {
  const manual = await createFixture();
  await updatePaymentStatus(prisma, manual.target.id, "SUCCESS", { sendConfirmationEmail: async () => {} });
  assert.deepEqual((await paymentStates(manual.invoice.id)).map(({ type, status }) => [type, status]), [
    ["DEPOSIT", "SUCCESS"], ["ROOM_PAYMENT", "FAILED"], ["SERVICE_PAYMENT", "FAILED"], ["REFUND", "PENDING"],
  ]);

  const sepay = await createFixture();
  const event = {
    paymentId: sepay.target.id,
    providerTransactionId: `${Date.now()}182`,
    accountNumber,
    amount: "100.00",
  };
  const first = await reconcileSePayPayment(prisma, event, {
    expectedAccountNumber: accountNumber,
    sendConfirmationEmail: async () => {},
  });
  const replay = await reconcileSePayPayment(prisma, event, {
    expectedAccountNumber: accountNumber,
    sendConfirmationEmail: async () => {},
  });
  assert.equal(first.reason, "PAYMENT_RECONCILED");
  assert.equal(replay.reason, "ALREADY_PROCESSED");
  assert.deepEqual((await paymentStates(sepay.invoice.id)).map(({ type, status }) => [type, status]), [
    ["DEPOSIT", "SUCCESS"], ["ROOM_PAYMENT", "FAILED"], ["SERVICE_PAYMENT", "FAILED"], ["REFUND", "PENDING"],
  ]);
  assert.equal(await prisma.providerEvent.count({ where: { paymentId: sepay.target.id } }), 1);
});

liveTest("live partial settlement preserves competitors", async () => {
  const partial = await createFixture({ amount: "30.00" });
  await updatePaymentStatus(prisma, partial.target.id, "SUCCESS", { sendConfirmationEmail: async () => {} });
  const invoice = await prisma.invoice.findUnique({ where: { id: partial.invoice.id } });
  assert.equal(invoice.remainingAmount.toString(), "70");
  assert.deepEqual((await paymentStates(partial.invoice.id)).map(({ status }) => status), [
    "SUCCESS", "PENDING", "PENDING", "PENDING",
  ]);
});

liveTest("live competing SUCCESS attempts serialize and leave no pending collection after settlement", async () => {
  const fixture = await createFixture();
  const results = await Promise.allSettled([
    updatePaymentStatus(prisma, fixture.target.id, "SUCCESS", { sendConfirmationEmail: async () => {} }),
    updatePaymentStatus(prisma, fixture.firstCompetitor.id, "SUCCESS", { sendConfirmationEmail: async () => {} }),
  ]);
  assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(results.filter(({ status }) => status === "rejected").length, 1);
  assert.equal(results.find(({ status }) => status === "rejected").reason.code, "PAYMENT_INVALID_STATUS");
  const payments = await paymentStates(fixture.invoice.id);
  assert.equal(payments.filter(({ type, status }) => type !== "REFUND" && status === "SUCCESS").length, 1);
  assert.equal(payments.filter(({ type, status }) => type !== "REFUND" && status === "PENDING").length, 0);
  assert.equal(payments.find(({ type }) => type === "REFUND").status, "PENDING");
  const invoice = await prisma.invoice.findUnique({ where: { id: fixture.invoice.id } });
  assert.equal(invoice.paidAmount.toString(), "100");
  assert.equal(invoice.remainingAmount.toString(), "0");
});
