import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { authoritativeCheckInInstant, isAutomaticRefundEligible } from "../src/services/booking/cancel.service.js";
import { calculateOriginalPaymentRefundableBalance, claimQueuedRefund, reserveCancellationRefundsInTransaction } from "../src/services/payment/refund.service.js";

const money = (value) => new Prisma.Decimal(value);

test("14:00 Asia/Ho_Chi_Minh is authoritative and arrival time is irrelevant", () => {
  const checkIn = new Date("2026-09-20T00:00:00.000Z");
  assert.equal(authoritativeCheckInInstant(checkIn).toISOString(), "2026-09-20T07:00:00.000Z");
  for (const arrivalTime of [null, "10:00:00", "14:00:00", "18:30:00"])
    assert.equal(isAutomaticRefundEligible(checkIn, new Date("2026-09-19T07:00:00.000Z"), arrivalTime), true);
});

test("24-hour boundary is inclusive to the second", () => {
  const checkIn = new Date("2026-09-20T00:00:00.000Z");
  assert.equal(isAutomaticRefundEligible(checkIn, new Date("2026-09-19T06:59:59.000Z")), true);
  assert.equal(isAutomaticRefundEligible(checkIn, new Date("2026-09-19T07:00:00.000Z")), true);
  assert.equal(isAutomaticRefundEligible(checkIn, new Date("2026-09-19T07:00:01.000Z")), false);
});

test("free-cancellation window and check-in time come from the booking policy", () => {
  const checkIn = new Date("2026-09-20T00:00:00.000Z");
  const policy = { freeCancellationHours: 48, checkInTime: "14:00" };
  assert.equal(isAutomaticRefundEligible(checkIn, new Date("2026-09-18T07:00:00.000Z"), policy), true);
  assert.equal(isAutomaticRefundEligible(checkIn, new Date("2026-09-18T07:00:01.000Z"), policy), false);
  const noon = { freeCancellationHours: 0, checkInTime: "12:00" };
  assert.equal(isAutomaticRefundEligible(checkIn, new Date("2026-09-20T05:00:00.000Z"), noon), true);
  assert.equal(isAutomaticRefundEligible(checkIn, new Date("2026-09-20T05:00:01.000Z"), noon), false);
});

test("per-original balance subtracts SUCCESS and PENDING but releases FAILED", () => {
  const original = { id: 1, amount: money(1_000_000) };
  const linked = (status, amount) => ({ type: "REFUND", originalPaymentId: 1, status, amount: money(amount) });
  assert.equal(calculateOriginalPaymentRefundableBalance(original, [linked("SUCCESS", 300000)]).toFixed(), "700000");
  assert.equal(calculateOriginalPaymentRefundableBalance(original, [linked("PENDING", 400000)]).toFixed(), "600000");
  assert.equal(calculateOriginalPaymentRefundableBalance(original, [linked("SUCCESS", 300000), linked("PENDING", 400000), linked("FAILED", 900000)]).toFixed(), "300000");
});

test("reservation creates separate queued obligations for eligible successful originals only", async () => {
  const created = [], locks = [];
  const tx = {
    $queryRaw: async (s, id) => { locks.push([s.join("?"), id]); return []; },
    payment: {
      findMany: async (args) => args.where.originalPaymentId ? [] : [
        { id: 2, invoiceId: 8, type: "DEPOSIT", status: "SUCCESS", amount: money(1000000) },
        { id: 3, invoiceId: 8, type: "ROOM_PAYMENT", status: "SUCCESS", amount: money(2000000) },
      ],
      findUnique: async ({ where }) => ({
        id: where.id,
        invoiceId: 8,
        type: where.id === 2 ? "DEPOSIT" : "ROOM_PAYMENT",
        status: "SUCCESS",
        amount: money(where.id === 2 ? 1000000 : 2000000),
      }),
      create: async ({ data }) => { created.push(data); return data; },
    },
  };
  await reserveCancellationRefundsInTransaction(tx, { invoiceId: 8, createdByUserId: 7, reason: "cancelled" });
  assert.deepEqual(created.map(({ originalPaymentId, amount, status, refundProcessingStatus }) => [originalPaymentId, amount.toFixed(), status, refundProcessingStatus]), [[2,"1000000","PENDING","QUEUED"],[3,"2000000","PENDING","QUEUED"]]);
  assert.deepEqual(locks.filter(([sql]) => !sql.includes("original_payment_id")).map(([, id]) => id), [2, 3]);
});

test("reservation rechecks original Payment after locking and skips a raced state change", async () => {
  let creates = 0;
  const tx = {
    $queryRaw: async () => [],
    payment: {
      findMany: async ({ where }) => where.originalPaymentId ? [] : [
        { id: 2, invoiceId: 8, type: "DEPOSIT", status: "SUCCESS", amount: money(10000) },
      ],
      findUnique: async () => ({
        id: 2, invoiceId: 8, type: "DEPOSIT", status: "FAILED", amount: money(10000),
      }),
      create: async () => { creates += 1; },
    },
  };
  await reserveCancellationRefundsInTransaction(tx, {
    invoiceId: 8, createdByUserId: 7, reason: "cancelled",
  });
  assert.equal(creates, 0);
});

test("atomic claim admits one worker, protects active lease, and recovers expired lease", async () => {
  let row = { state: "QUEUED", until: null };
  const client = { payment: { updateMany: async ({ where, data }) => {
    const now = where.OR[0].refundNextAttemptAt.lte;
    const eligible = ["QUEUED","RETRYABLE"].includes(row.state) || (row.state === "PROCESSING" && row.until <= now);
    if (!eligible) return { count: 0 };
    row = { state: data.refundProcessingStatus, until: data.refundClaimedUntil }; return { count: 1 };
  } } };
  const now = new Date("2026-09-01T00:00:00Z");
  assert.equal(await claimQueuedRefund(client, { refundId: 1, now, leaseMs: 1000 }), true);
  assert.equal(await claimQueuedRefund(client, { refundId: 1, now: new Date(now.getTime()+999), leaseMs: 1000 }), false);
  assert.equal(await claimQueuedRefund(client, { refundId: 1, now: new Date(now.getTime()+1000), leaseMs: 1000 }), true);
});

test("claim excludes refunds awaiting confirmation or manual review", async () => {
  for (const state of ["AWAITING_CONFIRMATION", "MANUAL_REVIEW", "COMPLETED"]) {
    const client = { payment: { updateMany: async ({ where }) => ({
      count: where.OR.some((branch) => branch.refundProcessingStatus === state) ? 1 : 0,
    }) } };
    assert.equal(await claimQueuedRefund(client, { refundId: 1 }), false);
  }
});
