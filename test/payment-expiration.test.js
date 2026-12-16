import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  DEFAULT_PAYMENT_EXPIRATION_MINUTES,
  getPaymentExpirationMinutes,
  paymentExpiresAt,
  transitionExpiredPendingPayment,
} from "../src/services/payment/expiration.service.js";
import {
  PAYMENT_EXPIRATION_CRON,
  resetPaymentExpirationSchedulerForTests,
  runPaymentExpirationSweep,
  startPaymentExpirationScheduler,
} from "../src/jobs/payment-expiration.job.js";
import { assertSePayTransferCheckoutEligible, PaymentInitiationError } from "../src/services/payment/initiation.service.js";

const NOW = new Date("2026-09-03T08:00:00.000Z");

test("Payment expiration config defaults to 15, accepts positive integers, and rejects invalid values", () => {
  assert.equal(DEFAULT_PAYMENT_EXPIRATION_MINUTES, 15);
  assert.equal(getPaymentExpirationMinutes({}), 15);
  assert.equal(getPaymentExpirationMinutes({ PAYMENT_EXPIRATION_MINUTES: "30" }), 30);
  for (const value of ["0", "-1", "1.5", "abc"]) {
    assert.equal(getPaymentExpirationMinutes({ PAYMENT_EXPIRATION_MINUTES: value }), 15);
  }
});

test("collection Payments receive a persisted deadline while REFUND does not", () => {
  assert.equal(
    paymentExpiresAt({ type: "DEPOSIT", now: NOW }).toISOString(),
    "2026-09-03T08:15:00.000Z",
  );
  assert.equal(paymentExpiresAt({ type: "ROOM_PAYMENT", now: NOW, expirationMinutes: 30 }).toISOString(), "2026-09-03T08:30:00.000Z");
  assert.equal(paymentExpiresAt({ type: "SERVICE_PAYMENT", now: NOW }).toISOString(), "2026-09-03T08:15:00.000Z");
  assert.equal(paymentExpiresAt({ type: "REFUND", now: NOW }), null);
});

function transactionFixture({ status = "PENDING", type = "DEPOSIT", expiredAt = new Date(NOW.getTime() - 1), beforeSecondRead } = {}) {
  const state = { status };
  let reads = 0;
  const locks = [];
  const tx = {
    $queryRaw: async (query) => { locks.push(query.strings?.join("") || String(query)); return []; },
    payment: {
      findUnique: async () => {
        reads += 1;
        if (reads === 1) return { invoiceId: 9, invoice: { bookingId: 7 } };
        beforeSecondRead?.(state);
        return { id: 4, invoiceId: 9, status: state.status, type, expiredAt };
      },
      updateMany: async ({ where, data }) => {
        if (state.status !== "PENDING" || where.id !== 4) return { count: 0 };
        state.status = data.status;
        return { count: 1 };
      },
    },
  };
  return { tx, state, locks };
}

test("expired PENDING transitions to FAILED after Booking, Invoice, Payment locks", async () => {
  const fixture = transactionFixture();
  const result = await transitionExpiredPendingPayment(fixture.tx, { paymentId: 4, now: NOW });
  assert.deepEqual(result, { transitioned: true, reason: "EXPIRED" });
  assert.equal(fixture.state.status, "FAILED");
  assert.equal(fixture.locks.length, 3);
  assert.match(fixture.locks[0], /Booking/);
  assert.match(fixture.locks[1], /Invoice/);
  assert.match(fixture.locks[2], /Payment/);
});

test("unexpired, SUCCESS, FAILED, and REFUND Payments remain unchanged", async () => {
  for (const options of [
    { expiredAt: new Date(NOW.getTime() + 1) },
    { status: "SUCCESS" },
    { status: "FAILED" },
    { type: "REFUND" },
  ]) {
    const fixture = transactionFixture(options);
    const result = await transitionExpiredPendingPayment(fixture.tx, { paymentId: 4, now: NOW });
    assert.equal(result.transitioned, false);
    assert.equal(fixture.state.status, options.status || "PENDING");
  }
});

test("webhook/admin success winning the lock prevents expiration", async () => {
  for (const winner of ["webhook", "admin"]) {
    const fixture = transactionFixture({ beforeSecondRead: (state) => { state.status = "SUCCESS"; } });
    const result = await transitionExpiredPendingPayment(fixture.tx, { paymentId: 4, now: NOW });
    assert.equal(result.transitioned, false, winner);
    assert.equal(fixture.state.status, "SUCCESS");
  }
});

test("expiration winning produces terminal FAILED for later webhook/admin handling", async () => {
  const fixture = transactionFixture();
  await transitionExpiredPendingPayment(fixture.tx, { paymentId: 4, now: NOW });
  assert.equal(fixture.state.status, "FAILED");
});

test("sweep logs only actual expiration at info and isolates candidate errors", async () => {
  const messages = { info: [], error: [], debug: [] };
  const log = {
    info: (data) => messages.info.push(data),
    error: (data) => messages.error.push(data),
    debug: (data) => messages.debug.push(data),
  };
  const good = transactionFixture();
  const client = {
    payment: { findMany: async () => [{ id: 4, invoiceId: 9 }, { id: 5, invoiceId: 10 }] },
    $transaction: async (callback) => {
      if (messages.info.length) throw new Error("isolated failure");
      return callback(good.tx);
    },
  };
  const summary = await runPaymentExpirationSweep({ client, now: NOW, logger: log });
  assert.deepEqual(summary, { candidates: 2, transitioned: 1, skipped: 0, failed: 1 });
  assert.equal(messages.info.length, 1);
  assert.equal(messages.error.length, 1);
  assert.equal(JSON.stringify(messages).includes("secret"), false);
});

test("scheduler uses five-minute cadence, warns once on invalid config, and does not duplicate", () => {
  resetPaymentExpirationSchedulerForTests();
  const calls = [];
  const warnings = [];
  const task = { stop() {} };
  const cronLibrary = { schedule: (...args) => { calls.push(args); return task; } };
  const first = startPaymentExpirationScheduler({
    env: { PAYMENT_EXPIRATION_MINUTES: "bad" },
    cronLibrary,
    logger: { warn: (data) => warnings.push(data), error() {} },
  });
  const second = startPaymentExpirationScheduler({ cronLibrary });
  assert.equal(first, second);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], PAYMENT_EXPIRATION_CRON);
  assert.deepEqual(calls[0][2], { timezone: "Asia/Ho_Chi_Minh" });
  assert.equal(warnings.length, 1);
  resetPaymentExpirationSchedulerForTests();
});

test("checkout accepts only unexpired PENDING and rejects expired/SUCCESS/FAILED", () => {
  const base = { id: 4, type: "DEPOSIT", method: "TRANSFER", status: "PENDING", invoice: { id: 9 } };
  assert.equal(assertSePayTransferCheckoutEligible({ ...base, expiredAt: new Date(NOW.getTime() + 1) }, NOW).id, 4);
  for (const payment of [
    { ...base, expiredAt: NOW },
    { ...base, status: "SUCCESS" },
    { ...base, status: "FAILED" },
  ]) assert.throws(() => assertSePayTransferCheckoutEligible(payment, NOW), PaymentInitiationError);
});

test("creation paths persist expiredAt and server owns scheduler startup", async () => {
  const common = await readFile(new URL("../src/controllers/payment.controller.js", import.meta.url), "utf8");
  const admin = await readFile(new URL("../src/controllers/payment-admin.controller.js", import.meta.url), "utf8");
  const server = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(common, /expiredAt:\s*paymentExpiresAt/);
  assert.match(admin, /expiredAt:\s*paymentExpiresAt/);
  assert.match(server, /startPaymentExpirationScheduler\(\)/);
});
