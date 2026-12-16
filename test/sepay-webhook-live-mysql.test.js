import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";

import { app } from "../src/app.js";
import { prisma } from "../src/config/prisma.js";
import { createAccessToken } from "../src/services/auth-token.service.js";

const live = process.env.RUN_LIVE_MYSQL_SEPAY === "1";
const liveTest = (name, fn) => test(name, { skip: !live }, fn);
const secret = "phase-7-3-local-hmac-secret";
const accountNumber = "phase-7-3-local-account";
const refundSecret = "phase-7-10k-local-refund-hmac-secret";
const refundSourceAccount = "phase-7-10k-local-source-account";

let server;
let baseUrl;
let adminToken;
const fixtureIds = [];

test.before(async () => {
  if (!live) return;
  process.env.SEPAY_WEBHOOK_SECRET = secret;
  process.env.SEPAY_BANK_ACCOUNT = accountNumber;
  process.env.SEPAY_INBOUND_ACCOUNT_SCOPE = "LIVE_INBOUND";
  process.env.SEPAY_REFUND_WEBHOOK_SECRET = refundSecret;
  process.env.SEPAY_REFUND_SOURCE_ACCOUNT = refundSourceAccount;
  process.env.SEPAY_REFUND_ACCOUNT_SCOPE = "LIVE_REFUND";
  adminToken = createAccessToken({
    id: 999999,
    email: "phase-live-admin@example.invalid",
    type: "STAFF",
    staff: { isAdmin: true, position: "MANAGER" },
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (!live) return;
  for (const { bookingId, roomId, roomTypeId } of fixtureIds) {
    await prisma.providerEvent.deleteMany({
      where: { payment: { invoice: { bookingId } } },
    });
    await prisma.payment.deleteMany({
      where: { invoice: { bookingId }, type: "REFUND" },
    });
    await prisma.booking.deleteMany({ where: { id: bookingId } });
    await prisma.room.deleteMany({ where: { id: roomId } });
    await prisma.roomType.deleteMany({ where: { id: roomTypeId } });
  }
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await prisma.$disconnect();
});

async function fixture({ paymentCount = 1 } = {}) {
  const token = randomUUID().replaceAll("-", "");
  const roomType = await prisma.roomType.create({
    data: {
      name: `Phase 7.3 ${token}`,
      capacity: 2,
      description: "Isolated live webhook verification fixture",
      basePrice: "100.00",
    },
  });
  const room = await prisma.room.create({
    data: { name: `P73-${token.slice(0, 12)}`, roomTypeId: roomType.id },
  });
  const booking = await prisma.booking.create({
    data: {
      bookingCode: `P73B${token}`,
      roomId: room.id,
      checkIn: new Date("2026-10-10T00:00:00.000Z"),
      checkOut: new Date("2026-10-11T00:00:00.000Z"),
      fullName: "Phase Live Verification",
      phone: "0900000000",
      email: "phase-live@example.invalid",
    },
  });
  const invoice = await prisma.invoice.create({
    data: {
      invoiceCode: `P73I${token}`,
      bookingId: booking.id,
      items: {
        create: {
          type: "ROOM",
          description: "Live SePay verification",
          quantity: 1,
          unitPrice: "100.00",
          totalPrice: "100.00",
        },
      },
      payments: {
        create: Array.from({ length: paymentCount }, () => ({
          type: "DEPOSIT",
          amount: "100.00",
          method: "TRANSFER",
        })),
      },
    },
    include: { payments: true },
  });
  fixtureIds.push({ bookingId: booking.id, roomId: room.id, roomTypeId: roomType.id });
  return { booking, invoice, payments: invoice.payments };
}

function providerPayload(paymentId, providerTransactionId, overrides = {}) {
  return {
    id: providerTransactionId,
    gateway: "MBBank",
    transactionDate: "2026-09-02 22:30:00",
    accountNumber,
    subAccount: "",
    code: `DH${paymentId}`,
    content: `Thanh toan DH${paymentId}`,
    transferType: "in",
    transferAmount: 100,
    accumulated: 100,
    referenceCode: `P73-${providerTransactionId}`,
    description: null,
    ...overrides,
  };
}

async function deliver(payload) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `sha256=${createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex")}`;
  const response = await fetch(`${baseUrl}/webhook/sepay`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-sepay-signature": signature,
      "x-sepay-timestamp": timestamp,
    },
    body,
  });
  return { status: response.status, body: await response.json() };
}

async function deliverRefund(payload) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `sha256=${createHmac("sha256", refundSecret)
    .update(`${timestamp}.${body}`)
    .digest("hex")}`;
  const response = await fetch(`${baseUrl}/webhook/sepay/refund`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-sepay-signature": signature,
      "x-sepay-timestamp": timestamp,
    },
    body,
  });
  return { status: response.status, body: await response.json() };
}

async function refundFixture() {
  const f = await fixture();
  const original = await prisma.payment.update({
    where: { id: f.payments[0].id },
    data: { status: "SUCCESS", paidAt: new Date(), type: "ROOM_PAYMENT" },
  });
  await prisma.booking.update({ where: { id: f.booking.id }, data: { status: "CHECKED_OUT" } });
  await prisma.invoice.update({
    where: { id: f.invoice.id },
    data: { status: "DONE", paidAt: new Date(), paidAmount: "100", remainingAmount: "0" },
  });
  const refund = await prisma.payment.create({
    data: {
      invoiceId: f.invoice.id,
      originalPaymentId: original.id,
      type: "REFUND",
      amount: "40",
      method: "TRANSFER",
      status: "PENDING",
      refundReason: "Phase 7.10K live verification",
    },
  });
  return { ...f, original, refund };
}

async function adminUpdate(paymentId, status) {
  const response = await fetch(`${baseUrl}/api/admin/payments/${paymentId}`, {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${adminToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ status }),
  });
  return { status: response.status, body: await response.json() };
}

async function state(f) {
  return {
    booking: await prisma.booking.findUnique({ where: { id: f.booking.id } }),
    invoice: await prisma.invoice.findUnique({ where: { id: f.invoice.id } }),
    payments: await prisma.payment.findMany({
      where: { invoiceId: f.invoice.id },
      orderBy: { id: "asc" },
    }),
    providerEvents: await prisma.providerEvent.findMany({
      where: { payment: { invoiceId: f.invoice.id } },
      orderBy: { id: "asc" },
    }),
  };
}

liveTest("live MySQL happy path persists Payment, Invoice, and Booking state", async () => {
  const f = await fixture();
  const providerId = `${Date.now()}01`;
  assert.deepEqual(await deliver(providerPayload(f.payments[0].id, providerId)), {
    status: 200,
    body: { success: true },
  });
  const persisted = await state(f);
  assert.equal(persisted.payments[0].status, "SUCCESS");
  assert.equal(persisted.providerEvents.length, 1);
  assert.equal(persisted.providerEvents[0].providerTransactionId, providerId);
  assert.equal(persisted.providerEvents[0].paymentId, f.payments[0].id);
  assert.equal(persisted.providerEvents[0].direction, "IN");
  assert.equal(persisted.providerEvents[0].accountScope, "LIVE_INBOUND");
  assert.ok(persisted.providerEvents[0].receivedAt instanceof Date);
  assert.ok(persisted.payments[0].paidAt instanceof Date);
  assert.equal(
    persisted.providerEvents[0].receivedAt.toISOString(),
    persisted.payments[0].paidAt.toISOString(),
  );
  assert.equal(persisted.invoice.status, "ACTIVE");
  assert.equal(persisted.invoice.paidAmount.toString(), "100");
  assert.equal(persisted.invoice.remainingAmount.toString(), "0");
  assert.equal(persisted.booking.status, "CONFIRMED");
});

liveTest("live outbound reconciliation persists ProviderEvent and preserves lifecycle caches", async () => {
  const f = await refundFixture();
  const beforeBooking = await prisma.booking.findUnique({ where: { id: f.booking.id } });
  const beforeInvoice = await prisma.invoice.findUnique({ where: { id: f.invoice.id } });
  const providerId = `${Date.now()}91`;
  const payload = {
    id: providerId,
    transferType: "out",
    transferAmount: 40,
    accountNumber: refundSourceAccount,
    code: "",
    content: `DH${f.refund.id}`,
  };
  assert.deepEqual(await deliverRefund(payload), { status: 200, body: { success: true } });
  assert.deepEqual(await deliverRefund(payload), { status: 200, body: { success: true } });
  const refund = await prisma.payment.findUnique({
    where: { id: f.refund.id },
    include: { providerEvent: true },
  });
  const afterBooking = await prisma.booking.findUnique({ where: { id: f.booking.id } });
  const afterInvoice = await prisma.invoice.findUnique({ where: { id: f.invoice.id } });
  assert.equal(refund.status, "SUCCESS");
  assert.equal(refund.providerEvent.direction, "OUT");
  assert.equal(refund.providerEvent.providerTransactionId, providerId);
  assert.equal(afterBooking.status, beforeBooking.status);
  assert.equal(afterInvoice.status, beforeInvoice.status);
  assert.equal(afterInvoice.paidAmount.toString(), beforeInvoice.paidAmount.toString());
  assert.equal(afterInvoice.remainingAmount.toString(), beforeInvoice.remainingAmount.toString());
  assert.equal(afterInvoice.paidAt.toISOString(), beforeInvoice.paidAt.toISOString());
});

liveTest("same provider ID is independently valid for IN and OUT scopes", async () => {
  const inbound = await fixture();
  const outbound = await refundFixture();
  const providerId = `${Date.now()}92`;
  await deliver(providerPayload(inbound.payments[0].id, providerId));
  await deliverRefund({
    id: providerId,
    transferType: "out",
    transferAmount: 40,
    accountNumber: refundSourceAccount,
    code: `DH${outbound.refund.id}`,
    content: "ignored",
  });
  const events = await prisma.providerEvent.findMany({
    where: { providerTransactionId: providerId },
    orderBy: { direction: "asc" },
  });
  assert.equal(events.length, 2);
  assert.deepEqual(events.map((event) => event.direction), ["IN", "OUT"]);
});

liveTest("two concurrent HTTP deliveries produce one financial mutation", async () => {
  const f = await fixture();
  const providerId = `${Date.now()}02`;
  const payload = providerPayload(f.payments[0].id, providerId);
  const responses = await Promise.all([deliver(payload), deliver(payload)]);
  assert.deepEqual(responses, [
    { status: 200, body: { success: true } },
    { status: 200, body: { success: true } },
  ]);
  const persisted = await state(f);
  assert.equal(persisted.payments.length, 1);
  assert.equal(persisted.payments[0].status, "SUCCESS");
  assert.equal(persisted.providerEvents.length, 1);
  assert.equal(persisted.providerEvents[0].providerTransactionId, providerId);
  assert.equal(persisted.invoice.paidAmount.toString(), "100");
  assert.equal(persisted.booking.status, "CONFIRMED");
});

liveTest("one provider transaction cannot bind to two Payments", async () => {
  const f = await fixture({ paymentCount: 2 });
  const providerId = `${Date.now()}03`;
  assert.equal((await deliver(providerPayload(f.payments[0].id, providerId))).status, 200);
  assert.equal((await deliver(providerPayload(f.payments[1].id, providerId))).status, 200);
  const persisted = await state(f);
  assert.equal(persisted.payments[0].status, "SUCCESS");
  assert.equal(persisted.payments[1].status, "PENDING");
  assert.equal(persisted.providerEvents.length, 1);
  assert.equal(persisted.providerEvents[0].paymentId, f.payments[0].id);
  assert.equal(persisted.invoice.paidAmount.toString(), "100");
});

liveTest("a different provider event cannot bind to an already-bound Payment", async () => {
  const f = await fixture();
  const firstProviderId = `${Date.now()}31`;
  const secondProviderId = `${Date.now()}32`;
  assert.equal((await deliver(providerPayload(f.payments[0].id, firstProviderId))).status, 200);
  assert.equal((await deliver(providerPayload(f.payments[0].id, secondProviderId))).status, 200);
  const persisted = await state(f);
  assert.equal(persisted.payments[0].status, "SUCCESS");
  assert.equal(persisted.providerEvents.length, 1);
  assert.equal(persisted.providerEvents[0].providerTransactionId, firstProviderId);
  assert.equal(persisted.invoice.paidAmount.toString(), "100");
  assert.equal(persisted.booking.status, "CONFIRMED");
});

liveTest("admin and webhook races remain serialized without deadlocks", async () => {
  for (const manualStatus of ["SUCCESS", "FAILED"]) {
    const f = await fixture();
    const providerId = `${Date.now()}${manualStatus === "SUCCESS" ? "04" : "05"}`;
    const results = await Promise.allSettled([
      deliver(providerPayload(f.payments[0].id, providerId)),
      adminUpdate(f.payments[0].id, manualStatus),
    ]);
    assert.equal(results[0].status, "fulfilled");
    assert.deepEqual(results[0].value, { status: 200, body: { success: true } });
    assert.equal(results[1].status, "fulfilled");
    assert.notEqual(results[1].value.status, 500);
    assert.equal(typeof results[1].value.body.success, "boolean");
    const persisted = await state(f);
    assert.ok(["SUCCESS", "FAILED"].includes(persisted.payments[0].status));
    if (persisted.payments[0].status === "FAILED") {
      assert.equal(persisted.booking.status, "PENDING");
    } else {
      assert.equal(persisted.booking.status, "CONFIRMED");
    }
  }

  const manualSuccessFirst = await fixture();
  assert.equal((await adminUpdate(manualSuccessFirst.payments[0].id, "SUCCESS")).status, 200);
  assert.equal((await deliver(providerPayload(
    manualSuccessFirst.payments[0].id,
    `${Date.now()}06`,
  ))).status, 200);
  assert.equal((await state(manualSuccessFirst)).payments[0].status, "SUCCESS");

  const manualFailedFirst = await fixture();
  assert.equal((await adminUpdate(manualFailedFirst.payments[0].id, "FAILED")).status, 200);
  assert.equal((await deliver(providerPayload(
    manualFailedFirst.payments[0].id,
    `${Date.now()}07`,
  ))).status, 200);
  const failedState = await state(manualFailedFirst);
  assert.equal(failedState.payments[0].status, "FAILED");
  assert.equal(failedState.booking.status, "PENDING");
});

liveTest("account mismatch acknowledges safely without database mutation", async () => {
  const f = await fixture();
  const response = await deliver(providerPayload(
    f.payments[0].id,
    `${Date.now()}08`,
    { accountNumber: "wrong-account" },
  ));
  assert.deepEqual(response, { status: 200, body: { success: true } });
  const persisted = await state(f);
  assert.equal(persisted.payments[0].status, "PENDING");
  assert.equal(persisted.booking.status, "PENDING");
});
