import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import {
  calculateLateCancellationRetention,
  calculateLateCheckOutCharge,
  holdWithoutDepositDeadline,
  noShowDeadline,
} from "../src/services/booking/policy.service.js";
import {
  transitionExpiredPendingBooking,
  transitionPaidConfirmedBookingOverdue,
} from "../src/services/booking/expiration.service.js";
import { reserveCancellationRefundsInTransaction } from "../src/services/payment/refund.service.js";
import { SETTING_DEFAULTS } from "../src/validators/setting.validator.js";

const policy = structuredClone(SETTING_DEFAULTS.bookingPolicy);
const day = (value) => new Date(`${value}T00:00:00.000Z`);
const at = (value) => new Date(`${value}+07:00`);

test("no-show and hold deadlines follow the hotel clock", () => {
  assert.equal(noShowDeadline(day("2026-12-20"), policy).toISOString(), at("2026-12-20T23:59:00").toISOString());
  assert.equal(holdWithoutDepositDeadline(day("2026-12-20"), policy).toISOString(), at("2026-12-19T18:00:00").toISOString());
  assert.equal(noShowDeadline(day("2026-12-20"), { noShowAt: "20:00" }).toISOString(), at("2026-12-20T20:00:00").toISOString());
});

test("late check-out: free until check-out time, percent until full-night time, then one night", () => {
  const base = { checkOut: day("2026-12-20"), nightlyRate: 1_000_000, policy };
  assert.equal(calculateLateCheckOutCharge({ ...base, now: at("2026-12-20T12:00:00") }).tier, "NONE");
  const partial = calculateLateCheckOutCharge({ ...base, now: at("2026-12-20T14:30:00") });
  assert.deepEqual([partial.tier, partial.amount.toFixed()], ["PARTIAL", "500000"]);
  const full = calculateLateCheckOutCharge({ ...base, now: at("2026-12-20T18:00:01") });
  assert.deepEqual([full.tier, full.amount.toFixed()], ["FULL_NIGHT", "1000000"]);
  // Another day is an extension, not a late check-out.
  assert.equal(calculateLateCheckOutCharge({ ...base, now: at("2026-12-19T15:00:00") }).tier, "NONE");
});

test("late cancellation keeps at most N nights and refunds the rest", () => {
  const r = calculateLateCancellationRetention({ paidAmount: 3_000_000, nightlyTotal: 1_134_000, policy });
  assert.deepEqual([r.maxNights, r.retained.toFixed(), r.refund.toFixed()], [1, "1134000", "1866000"]);
  const small = calculateLateCancellationRetention({ paidAmount: 500_000, nightlyTotal: 1_134_000, policy });
  assert.equal(small.refund.toFixed(), "0");
  const none = calculateLateCancellationRetention({ paidAmount: 500_000, nightlyTotal: 1_134_000, policy: { lateCancellationMaxNights: 0 } });
  assert.equal(none.refund.toFixed(), "500000");
});

function pendingTx(booking) {
  const updates = [];
  return {
    updates,
    tx: {
      $queryRaw: async () => [],
      booking: {
        findUnique: async () => ({ id: 1, status: "PENDING", createdAt: at("2026-12-10T08:00:00"), ...booking }),
        updateMany: async (args) => { updates.push(args); return { count: 1 }; },
      },
      payment: { findFirst: async () => null },
    },
  };
}

test("staff hold without deposit is kept until the policy time the day before arrival", async () => {
  const cutoff = at("2026-12-19T19:00:00");
  const staff = { staffId: 3, checkIn: day("2026-12-20") };
  let { tx, updates } = pendingTx(staff);
  let result = await transitionExpiredPendingBooking(tx, { bookingId: 1, cutoff, now: at("2026-12-19T17:00:00"), policy });
  assert.deepEqual([result.reason, updates.length], ["HOLD_ACTIVE", 0]);
  ({ tx, updates } = pendingTx(staff));
  result = await transitionExpiredPendingBooking(tx, { bookingId: 1, cutoff, now: at("2026-12-19T18:00:00"), policy });
  assert.equal(result.transitioned, true);
  ({ tx, updates } = pendingTx(staff));
  result = await transitionExpiredPendingBooking(tx, { bookingId: 1, cutoff, now: at("2026-12-19T18:00:00"), policy: { ...policy, autoCancelUnpaidHold: false } });
  assert.equal(result.reason, "HOLD_KEPT");
  // Online bookings keep the short payment window.
  ({ tx, updates } = pendingTx({ staffId: null, checkIn: day("2026-12-20") }));
  result = await transitionExpiredPendingBooking(tx, { bookingId: 1, cutoff, now: at("2026-12-10T09:00:00"), policy });
  assert.equal(result.transitioned, true);
});

test("confirmed arrival becomes OVERDUE once the no-show time passes on the arrival day", async () => {
  const make = () => ({
    $queryRaw: async () => [],
    booking: {
      findUnique: async () => ({ id: 1, status: "CONFIRMED", checkIn: day("2026-12-20"), checkOut: day("2026-12-22") }),
      updateMany: async () => ({ count: 1 }),
    },
    payment: { findFirst: async () => ({ id: 9 }) },
  });
  const custom = { ...policy, noShowAt: "20:00" };
  const before = await transitionPaidConfirmedBookingOverdue(make(), { bookingId: 1, hotelToday: day("2026-12-20"), now: at("2026-12-20T19:59:00"), policy: custom });
  assert.equal(before.transitioned, false);
  const after = await transitionPaidConfirmedBookingOverdue(make(), { bookingId: 1, hotelToday: day("2026-12-20"), now: at("2026-12-20T20:00:00"), policy: custom });
  assert.equal(after.transitioned, true);
});

test("refund reservation honours a total cap across original payments", async () => {
  const money = (value) => new Prisma.Decimal(value);
  const created = [];
  const tx = {
    $queryRaw: async () => [],
    payment: {
      findMany: async ({ where }) => where.originalPaymentId ? [] : [
        { id: 2, invoiceId: 8, type: "DEPOSIT", status: "SUCCESS", amount: money(1_000_000) },
        { id: 3, invoiceId: 8, type: "ROOM_PAYMENT", status: "SUCCESS", amount: money(2_000_000) },
      ],
      findUnique: async ({ where }) => ({ id: where.id, invoiceId: 8, type: where.id === 2 ? "DEPOSIT" : "ROOM_PAYMENT", status: "SUCCESS", amount: money(where.id === 2 ? 1_000_000 : 2_000_000) }),
      create: async ({ data }) => { created.push(data); return data; },
    },
  };
  await reserveCancellationRefundsInTransaction(tx, { invoiceId: 8, createdByUserId: 7, reason: "late", maxAmount: 1_500_000 });
  assert.deepEqual(created.map((item) => [item.originalPaymentId, item.amount.toFixed()]), [[2, "1000000"], [3, "500000"]]);
});
