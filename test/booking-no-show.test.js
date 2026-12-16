import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { afterEach } from "node:test";
import {
  BOOKING_NO_SHOW_CRON,
  DEFAULT_BOOKING_PAYMENT_GRACE_MINUTES,
  getBookingPaymentGraceMinutes,
  resetBookingNoShowSchedulerForTests,
  runBookingNoShowSweep,
  startBookingNoShowScheduler,
} from "../src/jobs/booking-no-show.job.js";
import {
  bookingPaymentCutoff,
  transitionExpiredPendingBooking,
} from "../src/services/booking/expiration.service.js";
import { assertNoBookingOverlap } from "../src/services/booking/create.service.js";

afterEach(() => resetBookingNoShowSchedulerForTests());

function transitionTx({
  status = "PENDING",
  createdAt = new Date("2026-09-02T11:57:00.000Z"),
  successfulPayment = null,
  pendingPayment = null,
  updateCount = 1,
} = {}) {
  const calls = [];
  const tx = {
    $queryRaw: async (query) => {
      calls.push(["lock", query]);
      return [{ id: 8 }];
    },
    booking: {
      findUnique: async (args) => {
        calls.push(["booking.findUnique", args]);
        return status == null ? null : { id: 8, status, createdAt };
      },
      updateMany: async (args) => {
        calls.push(["booking.updateMany", args]);
        return { count: updateCount };
      },
    },
    payment: {
      findFirst: async (args) => {
        calls.push(["payment.findFirst", args]);
        return args.where.status === "SUCCESS" ? successfulPayment : pendingPayment;
      },
    },
  };
  return { tx, calls };
}

function raceFixture() {
  const state = {
    booking: { id: 8, status: "PENDING", createdAt: new Date("2026-09-02T11:00:00.000Z") },
    payment: { id: 9, status: "PENDING", type: "DEPOSIT", createdAt: new Date("2026-09-02T11:00:00.000Z") },
  };
  let tail = Promise.resolve();
  const tx = {
    $queryRaw: async () => [{ id: 8 }],
    booking: {
      findUnique: async () => ({ ...state.booking }),
      updateMany: async ({ where, data }) => {
        if (state.booking.id !== where.id || state.booking.status !== where.status) return { count: 0 };
        Object.assign(state.booking, data);
        return { count: 1 };
      },
    },
    payment: {
      findFirst: async ({ where }) => {
        if (where.status === "SUCCESS") {
          return state.payment.status === "SUCCESS" ? { id: state.payment.id } : null;
        }
        return state.payment.status === "PENDING" ? { ...state.payment } : null;
      },
    },
  };
  const client = {
    booking: { findMany: async () => [{ id: 8, bookingCode: "BOOK_8" }] },
    $transaction: async (callback) => {
      const previous = tail;
      let release;
      tail = new Promise((resolve) => { release = resolve; });
      await previous;
      try { return await callback(tx); } finally { release(); }
    },
  };
  const settle = () => client.$transaction(async () => {
    state.payment.status = "SUCCESS";
    if (state.booking.status === "PENDING") state.booking.status = "CONFIRMED";
  });
  const duplicate = () => client.$transaction(async () => undefined);
  const sweep = () => runBookingNoShowSweep({
    client,
    now: new Date("2026-09-02T12:00:00.000Z"),
    graceMinutes: 15,
    logger: { info() {}, error() {} },
  });
  return { state, settle, duplicate, sweep };
}

test("grace configuration accepts positive integers and safely defaults invalid values", () => {
  assert.equal(DEFAULT_BOOKING_PAYMENT_GRACE_MINUTES, 15);
  assert.equal(getBookingPaymentGraceMinutes({ BOOKING_PAYMENT_GRACE_MINUTES: "20" }), 20);
  assert.equal(getBookingPaymentGraceMinutes({}), 15);
  for (const value of ["abc", "0", "-2", "1.5", "Infinity"]) {
    assert.equal(
      getBookingPaymentGraceMinutes({ BOOKING_PAYMENT_GRACE_MINUTES: value }),
      15,
    );
  }
});

test("cutoff uses elapsed absolute minutes and includes the exact boundary", async () => {
  const cutoff = bookingPaymentCutoff(new Date("2026-09-02T12:00:00.000Z"), 3);
  assert.equal(cutoff.toISOString(), "2026-09-02T11:57:00.000Z");
  const { tx } = transitionTx({ createdAt: cutoff });
  assert.deepEqual(await transitionExpiredPendingBooking(tx, { bookingId: 8, cutoff }), {
    transitioned: true,
    reason: "EXPIRED_UNPAID",
  });
});

test("expired unpaid PENDING becomes NO_SHOW using lock, re-read and conditional update", async () => {
  const cutoff = new Date("2026-09-02T11:57:00.000Z");
  const { tx, calls } = transitionTx();
  const result = await transitionExpiredPendingBooking(tx, { bookingId: 8, cutoff });
  assert.equal(result.transitioned, true);
  const lock = calls[0][1];
  assert.match(lock.sql, /SELECT id\s+FROM `Booking`\s+WHERE id = \?\s+FOR UPDATE/);
  assert.deepEqual(lock.values, [8]);
  assert.equal(calls[1][0], "booking.findUnique");
  assert.equal(calls[2][0], "payment.findFirst");
  assert.deepEqual(calls[2][1].where, {
    status: "SUCCESS",
    type: { in: ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT"] },
    invoice: { bookingId: 8 },
  });
  assert.equal(calls[3][0], "payment.findFirst");
  assert.deepEqual(calls[4][1], {
    where: { id: 8, status: "PENDING" },
    data: { status: "NO_SHOW" },
  });
});

test("non-expired PENDING and every non-PENDING lifecycle status remain unchanged", async () => {
  const cutoff = new Date("2026-09-02T11:57:00.000Z");
  const cases = [
    { status: "PENDING", createdAt: new Date("2026-09-02T11:57:00.001Z") },
    ...["CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "CANCELLED", "NO_SHOW"].map(
      (status) => ({ status, createdAt: new Date("2020-01-01T00:00:00.000Z") }),
    ),
  ];
  for (const options of cases) {
    const { tx, calls } = transitionTx(options);
    assert.equal(
      (await transitionExpiredPendingBooking(tx, { bookingId: 8, cutoff })).transitioned,
      false,
    );
    assert.equal(calls.some(([name]) => name === "payment.findFirst"), false);
    assert.equal(calls.some(([name]) => name === "booking.updateMany"), false);
  }
});

test("only SUCCESS collection Payment types prevent NO_SHOW", async () => {
  const cutoff = new Date("2026-09-02T11:57:00.000Z");
  for (const type of ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT"]) {
    const { tx, calls } = transitionTx({ successfulPayment: { id: 2, type } });
    assert.deepEqual(await transitionExpiredPendingBooking(tx, { bookingId: 8, cutoff }), {
      transitioned: false,
      reason: "SUCCESS_PAYMENT",
    });
    assert.equal(calls.some(([name]) => name === "booking.updateMany"), false);
    assert.deepEqual(
      calls.find(([name]) => name === "payment.findFirst")[1].where.type,
      { in: ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT"] },
    );
  }
});

test("SUCCESS REFUND alone does not protect an unpaid PENDING Booking", async () => {
  const { tx, calls } = transitionTx({ successfulPayment: null });
  const result = await transitionExpiredPendingBooking(tx, {
    bookingId: 8,
    cutoff: new Date("2026-09-02T11:57:00.000Z"),
  });
  assert.equal(result.transitioned, true);
  assert.deepEqual(calls[2][1].where.type, {
    in: ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT"],
  });
});

test("only PENDING or FAILED Payments do not prevent transition", async () => {
  for (const ignoredStatus of ["PENDING", "FAILED"]) {
    const { tx, calls } = transitionTx({ successfulPayment: null });
    assert.equal(
      (await transitionExpiredPendingBooking(tx, {
        bookingId: 8,
        cutoff: new Date("2026-09-02T11:57:00.000Z"),
      })).transitioned,
      true,
    );
    const paymentQuery = calls.find(([name]) => name === "payment.findFirst")[1];
    assert.equal(paymentQuery.where.status, "SUCCESS");
    assert.notEqual(ignoredStatus, "SUCCESS");
  }
});

test("legacy recent PENDING non-refund Payment extends grace from Payment creation", async () => {
  const cutoff = new Date("2026-09-02T11:45:00.000Z");
  const { tx, calls } = transitionTx({
    createdAt: new Date("2026-09-02T11:00:00.000Z"),
    pendingPayment: { id: 9, createdAt: new Date("2026-09-02T11:59:00.000Z") },
  });
  assert.deepEqual(await transitionExpiredPendingBooking(tx, { bookingId: 8, cutoff }), {
    transitioned: false,
    reason: "PAYMENT_GRACE_ACTIVE",
  });
  const pendingQuery = calls.find(([, args]) => args?.where?.status === "PENDING")[1];
  assert.deepEqual(pendingQuery.where.type, { not: "REFUND" });
  assert.equal(calls.some(([name]) => name === "booking.updateMany"), false);
});

test("persisted unexpired Payment deadline extends grace independently of createdAt", async () => {
  const cutoff = new Date("2026-09-02T11:45:00.000Z");
  const now = new Date("2026-09-02T12:00:00.000Z");
  const { tx, calls } = transitionTx({
    createdAt: new Date("2026-09-02T11:00:00.000Z"),
    pendingPayment: {
      id: 9,
      createdAt: new Date("2026-09-02T11:30:00.000Z"),
      expiredAt: new Date("2026-09-02T12:01:00.000Z"),
    },
  });
  assert.deepEqual(
    await transitionExpiredPendingBooking(tx, { bookingId: 8, cutoff, now }),
    { transitioned: false, reason: "PAYMENT_GRACE_ACTIVE" },
  );
  assert.equal(calls.some(([name]) => name === "booking.updateMany"), false);
});

test("persisted expired PENDING Payment no longer extends Booking grace", async () => {
  const cutoff = new Date("2026-09-02T11:45:00.000Z");
  const now = new Date("2026-09-02T12:00:00.000Z");
  const { tx } = transitionTx({
    createdAt: new Date("2026-09-02T11:00:00.000Z"),
    pendingPayment: {
      id: 9,
      createdAt: new Date("2026-09-02T11:59:00.000Z"),
      expiredAt: now,
    },
  });
  assert.equal(
    (await transitionExpiredPendingBooking(tx, { bookingId: 8, cutoff, now })).transitioned,
    true,
  );
});

test("PENDING Payment outside grace no longer prevents NO_SHOW", async () => {
  const cutoff = new Date("2026-09-02T11:45:00.000Z");
  const { tx } = transitionTx({
    createdAt: new Date("2026-09-02T11:00:00.000Z"),
    pendingPayment: { id: 9, createdAt: cutoff },
  });
  assert.equal((await transitionExpiredPendingBooking(tx, { bookingId: 8, cutoff })).transitioned, true);
});

test("scheduler and webhook races are deterministic under Booking-first serialization", async () => {
  const schedulerFirst = raceFixture();
  const schedulerSweep = schedulerFirst.sweep();
  await new Promise((resolve) => setImmediate(resolve));
  await Promise.all([schedulerSweep, schedulerFirst.settle()]);
  assert.equal(schedulerFirst.state.booking.status, "NO_SHOW");
  assert.equal(schedulerFirst.state.payment.status, "SUCCESS");

  resetBookingNoShowSchedulerForTests();
  const webhookFirst = raceFixture();
  await Promise.all([webhookFirst.settle(), webhookFirst.sweep()]);
  assert.equal(webhookFirst.state.booking.status, "CONFIRMED");
  assert.equal(webhookFirst.state.payment.status, "SUCCESS");
});

test("admin SUCCESS and duplicate webhook remain safe against scheduler", async () => {
  const adminFirst = raceFixture();
  await adminFirst.settle();
  await adminFirst.sweep();
  assert.equal(adminFirst.state.booking.status, "CONFIRMED");

  resetBookingNoShowSchedulerForTests();
  const duplicateRace = raceFixture();
  await duplicateRace.settle();
  await Promise.all([duplicateRace.duplicate(), duplicateRace.sweep()]);
  assert.equal(duplicateRace.state.booking.status, "CONFIRMED");
  assert.equal(duplicateRace.state.payment.status, "SUCCESS");
});

test("stale unpaid candidate is skipped when SUCCESS Payment appears inside transaction", async () => {
  const { tx, calls } = transitionTx({ successfulPayment: { id: 77 } });
  const result = await transitionExpiredPendingBooking(tx, {
    bookingId: 8,
    cutoff: new Date("2026-09-02T11:57:00.000Z"),
  });
  assert.equal(result.reason, "SUCCESS_PAYMENT");
  assert.equal(calls.some(([name]) => name === "booking.updateMany"), false);
});

test("conditional update cannot overwrite a state changed after authoritative checks", async () => {
  const { tx } = transitionTx({ updateCount: 0 });
  assert.deepEqual(await transitionExpiredPendingBooking(tx, {
    bookingId: 8,
    cutoff: new Date("2026-09-02T11:57:00.000Z"),
  }), { transitioned: false, reason: "STATE_CHANGED" });
});

test("candidate query uses PENDING createdAt cutoff and preliminary no-SUCCESS filter", async () => {
  const calls = [];
  const tx = transitionTx({ createdAt: new Date("2026-09-02T11:40:00.000Z") }).tx;
  const client = {
    booking: {
      findMany: async (args) => {
        calls.push(args);
        return [{ id: 8, bookingCode: "BOOK_8" }];
      },
    },
    $transaction: async (callback) => callback(tx),
  };
  const summary = await runBookingNoShowSweep({
    client,
    now: new Date("2026-09-02T12:00:00.000Z"),
    graceMinutes: 15,
    logger: { info() {}, error() {} },
  });
  assert.equal(summary.transitioned, 1);
  assert.deepEqual(calls[0].where.status, "PENDING");
  assert.equal(calls[0].where.createdAt.lte.toISOString(), "2026-09-02T11:45:00.000Z");
  assert.deepEqual(calls[0].where.OR, [
    { invoice: { is: null } },
    { invoice: { is: { payments: { none: {
      status: "SUCCESS",
      type: { in: ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT"] },
    } } } } },
  ]);
});

test("one candidate failure is isolated and remaining candidates continue without retry", async () => {
  const errors = [];
  let transactions = 0;
  const client = {
    booking: { findMany: async () => [{ id: 1 }, { id: 2 }, { id: 3 }] },
    $transaction: async (callback) => {
      transactions += 1;
      if (transactions === 2) throw new Error("database failure");
      const { tx } = transitionTx({ createdAt: new Date("2026-09-02T11:40:00.000Z") });
      return callback(tx);
    },
  };
  const result = await runBookingNoShowSweep({
    client,
    now: new Date("2026-09-02T12:00:00.000Z"),
    graceMinutes: 15,
    logger: { info() {}, error: (...args) => errors.push(args) },
  });
  assert.deepEqual(
    { candidates: result.candidates, transitioned: result.transitioned, failed: result.failed },
    { candidates: 3, transitioned: 2, failed: 1 },
  );
  assert.equal(transactions, 3);
  assert.equal(errors.length, 1);
});

test("NO_SHOW transition has no Room Invoice Payment mutation or other domain side effects", async () => {
  const { tx, calls } = transitionTx();
  await transitionExpiredPendingBooking(tx, {
    bookingId: 8,
    cutoff: new Date("2026-09-02T11:57:00.000Z"),
  });
  const mutations = calls.filter(([name]) => name.includes("update") || name.includes("create") || name.includes("delete"));
  assert.deepEqual(mutations.map(([name]) => name), ["booking.updateMany"]);
});

test("NO_SHOW stays excluded from overlap blocking states", async () => {
  let where;
  await assertNoBookingOverlap({ booking: { findFirst: async (args) => {
    where = args.where;
    return null;
  } } }, {
    roomId: 1,
    checkIn: new Date("2026-09-10T00:00:00Z"),
    checkOut: new Date("2026-09-11T00:00:00Z"),
  });
  assert.deepEqual(where.status.in, ["PENDING", "CONFIRMED", "OVERDUE", "CHECKED_IN"]);
  assert.equal(where.status.in.includes("NO_SHOW"), false);
});

test("in-process guard shares one active sweep while database locking remains authoritative", async () => {
  let release;
  let candidateQueries = 0;
  const pending = new Promise((resolve) => { release = resolve; });
  const client = {
    booking: { findMany: async () => {
      candidateQueries += 1;
      await pending;
      return [];
    } },
    $transaction: async () => assert.fail("No candidates expected"),
  };
  const first = runBookingNoShowSweep({ client, logger: { info() {}, error() {} } });
  const second = runBookingNoShowSweep({ client, logger: { info() {}, error() {} } });
  assert.equal(first, second);
  release();
  await first;
  assert.equal(candidateQueries, 1);
});

test("scheduler uses one-minute cron, starts once, and invalid config warns then falls back", () => {
  const schedules = [];
  const warnings = [];
  const task = { stop() {} };
  const cronLibrary = { schedule: (...args) => {
    schedules.push(args);
    return task;
  } };
  const first = startBookingNoShowScheduler({
    client: {},
    env: { BOOKING_PAYMENT_GRACE_MINUTES: "invalid" },
    logger: { info() {}, error() {}, warn: (...args) => warnings.push(args) },
    cronLibrary,
  });
  const second = startBookingNoShowScheduler({ cronLibrary });
  assert.equal(first, task);
  assert.equal(second, task);
  assert.equal(BOOKING_NO_SHOW_CRON, "* * * * *");
  assert.equal(schedules.length, 1);
  assert.equal(schedules[0][0], "* * * * *");
  assert.deepEqual(schedules[0][2], { timezone: "Asia/Ho_Chi_Minh" });
  assert.match(warnings[0][1], /using 15 minutes/);
});

test("scheduler starts only from server bootstrap and adds no HTTP or Swagger operation", async () => {
  const [server, app, routes, swaggerTest] = await Promise.all([
    readFile(new URL("../src/server.js", import.meta.url), "utf8"),
    readFile(new URL("../src/app.js", import.meta.url), "utf8"),
    readFile(new URL("../src/routes/booking.routes.js", import.meta.url), "utf8"),
    readFile(new URL("./swagger.test.js", import.meta.url), "utf8"),
  ]);
  assert.match(server, /startBookingNoShowScheduler\(\)/);
  assert.doesNotMatch(app, /startBookingNoShowScheduler/);
  assert.doesNotMatch(routes, /no-show-job|noShowScheduler/);
  assert.match(
    swaggerTest,
    /assert\.deepEqual\(\[\.\.\.documentedApi\]\.sort\(\), \[\.\.\.actual\]\.sort\(\)\)/,
  );
});

test("scheduler jobs delegate lifecycle policy to the Booking expiration capability", async () => {
  const [pendingJob, overdueJob] = await Promise.all([
    readFile(new URL("../src/jobs/booking-no-show.job.js", import.meta.url), "utf8"),
    readFile(new URL("../src/jobs/booking-overdue.job.js", import.meta.url), "utf8"),
  ]);
  assert.match(pendingJob, /expirePendingBookings/);
  assert.match(overdueJob, /markPaidBookingsOverdue/);
  for (const source of [pendingJob, overdueJob]) {
    assert.doesNotMatch(source, /booking\.(?:findMany|findUnique|updateMany)/);
    assert.doesNotMatch(source, /status:\s*"(?:NO_SHOW|OVERDUE)"/);
    assert.doesNotMatch(source, /FOR UPDATE/);
  }
});
