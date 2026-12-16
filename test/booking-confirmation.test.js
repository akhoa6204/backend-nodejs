import assert from "node:assert/strict";
import test from "node:test";
import {
  CONFIRMATION_PAYMENT_TYPES,
  confirmBooking,
  confirmBookingInTransaction,
} from "../src/services/booking/confirm.service.js";

function booking(status = "PENDING", payments = []) {
  return { id: 7, status, invoice: { id: 11, payments } };
}

function transaction(initial) {
  const calls = [];
  const tx = {
    $queryRaw: async (strings, id) => {
      calls.push(["lock", strings.join("?"), id]);
      return [{ id }];
    },
    booking: {
      findFirst: async () => initial,
      update: async (args) => {
        calls.push(["booking.update", args]);
        return { ...initial, status: "CONFIRMED" };
      },
    },
    invoice: {
      update: async (args) => {
        calls.push(["invoice.update", args]);
        return { id: 11, status: "ACTIVE" };
      },
    },
  };
  return { tx, calls };
}

test("only successful collection Payment types qualify", async () => {
  assert.deepEqual(CONFIRMATION_PAYMENT_TYPES, [
    "DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT",
  ]);
  for (const type of CONFIRMATION_PAYMENT_TYPES) {
    const { tx, calls } = transaction(
      booking("PENDING", [{ type, status: "SUCCESS", amount: 1 }]),
    );
    const result = await confirmBookingInTransaction(tx, 7);
    assert.equal(result.status, "CONFIRMED");
    assert.match(calls[0][1], /SELECT id FROM Booking WHERE id = \? FOR UPDATE/);
    assert.deepEqual(calls[1][1].data, { status: "ACTIVE" });
    assert.deepEqual(calls[2][1].data, { status: "CONFIRMED" });
  }
});

test("SUCCESS REFUND alone cannot confirm a PENDING Booking", async () => {
  const { tx, calls } = transaction(
    booking("PENDING", [{ type: "REFUND", status: "SUCCESS", amount: 999 }]),
  );
  await assert.rejects(
    confirmBookingInTransaction(tx, 7),
    (error) => error.code === "PAYMENT_REQUIRED_TO_CONFIRM_BOOKING",
  );
  assert.equal(calls.some(([name]) => name.endsWith(".update")), false);
});

test("PENDING and FAILED payments cannot confirm a booking", async () => {
  const { tx, calls } = transaction(booking("PENDING", [
    { type: "DEPOSIT", status: "PENDING", amount: 10 },
    { type: "ROOM_PAYMENT", status: "FAILED", amount: 10 },
  ]));
  await assert.rejects(
    confirmBookingInTransaction(tx, 7),
    (error) => error.code === "PAYMENT_REQUIRED_TO_CONFIRM_BOOKING",
  );
  assert.equal(calls.length, 1);
});

test("CONFIRMED is idempotent and does not rewrite invoice or booking", async () => {
  const existing = booking("CONFIRMED", []);
  const { tx, calls } = transaction(existing);
  assert.equal(await confirmBookingInTransaction(tx, 7), existing);
  assert.equal(calls.length, 1);
});

test("terminal lifecycle states are never resurrected", async () => {
  for (const status of ["CANCELLED", "NO_SHOW", "CHECKED_IN", "CHECKED_OUT"]) {
    const { tx, calls } = transaction(
      status === "NO_SHOW" ? null : booking(status, [{ type: "DEPOSIT", status: "SUCCESS" }]),
    );
    await assert.rejects(
      confirmBookingInTransaction(tx, 7),
      (error) => error.code === (status === "NO_SHOW" ? "BOOKING_NOT_FOUND" : "INVALID_BOOKING_STATUS"),
    );
    assert.equal(calls.length, 1);
  }
});

test("confirmation wrapper uses one interactive transaction", async () => {
  const { tx } = transaction(booking("CONFIRMED"));
  let transactions = 0;
  const client = { $transaction: async (callback) => {
    transactions += 1;
    return callback(tx);
  } };
  assert.equal((await confirmBooking(client, 7, { sendConfirmationEmail: async () => assert.fail("already CONFIRMED must not dispatch") })).status, "CONFIRMED");
  assert.equal(transactions, 1);
});

test("explicit transition dispatches once only after commit and keeps response unchanged", async () => {
  const { tx } = transaction(booking("PENDING", [{ type: "DEPOSIT", status: "SUCCESS" }]));
  const order = [];
  let active = false;
  const client = { $transaction: async (callback) => {
    active = true;
    order.push("tx-start");
    const value = await callback(tx);
    order.push("transition");
    active = false;
    order.push("commit");
    return value;
  } };
  const sent = [];
  const result = await confirmBooking(client, 7, { sendConfirmationEmail: async (id) => {
    assert.equal(active, false);
    order.push("sender");
    sent.push(id);
    return { outcome: "SENT" };
  } });
  assert.equal(result.status, "CONFIRMED");
  assert.deepEqual(sent, [7]);
  assert.deepEqual(order, ["tx-start", "transition", "commit", "sender"]);
  assert.equal(Object.hasOwn(result, "newlyConfirmed"), false);
});

test("rollback, terminal state, and unexpected sender failure cannot escape", async () => {
  const pending = transaction(booking("PENDING", [{ type: "DEPOSIT", status: "SUCCESS" }]));
  let sends = 0;
  await assert.rejects(confirmBooking({ $transaction: async (callback) => {
    await callback(pending.tx);
    throw new Error("ROLLBACK");
  } }, 7, { sendConfirmationEmail: async () => { sends += 1; } }), /ROLLBACK/);
  assert.equal(sends, 0);

  const invalid = transaction(booking("CANCELLED", []));
  await assert.rejects(confirmBooking({ $transaction: (callback) => callback(invalid.tx) }, 7, {
    sendConfirmationEmail: async () => { sends += 1; },
  }), (error) => error.code === "INVALID_BOOKING_STATUS");
  assert.equal(sends, 0);

  const committed = transaction(booking("PENDING", [{ type: "DEPOSIT", status: "SUCCESS" }]));
  const result = await confirmBooking({ $transaction: (callback) => callback(committed.tx) }, 7, {
    sendConfirmationEmail: async () => { throw new Error("unexpected sender failure"); },
  });
  assert.equal(result.status, "CONFIRMED");
});

test("concurrent explicit confirmations intentionally dispatch once", async () => {
  let status = "PENDING";
  const tx = {
    $queryRaw: async () => [{ id: 7 }],
    booking: {
      findFirst: async () => ({
        id: 7,
        status,
        invoice: { id: 11, payments: [{ type: "DEPOSIT", status: "SUCCESS" }] },
      }),
      update: async () => ({ id: 7, status: (status = "CONFIRMED") }),
    },
    invoice: { update: async () => ({ id: 11, status: "ACTIVE" }) },
  };
  let queue = Promise.resolve();
  const client = { $transaction: (callback) => {
    const result = queue.then(() => callback(tx));
    queue = result.catch(() => {});
    return result;
  } };
  const sends = [];
  const sendConfirmationEmail = async (id) => { sends.push(id); return { outcome: "SENT" }; };
  const results = await Promise.all([
    confirmBooking(client, 7, { sendConfirmationEmail }),
    confirmBooking(client, 7, { sendConfirmationEmail }),
  ]);
  assert.deepEqual(results.map(({ status: value }) => value), ["CONFIRMED", "CONFIRMED"]);
  assert.deepEqual(sends, [7]);
});

test("post-commit no-recipient classification does not alter explicit success", async () => {
  const { tx } = transaction(booking("PENDING", [{ type: "DEPOSIT", status: "SUCCESS" }]));
  const result = await confirmBooking({ $transaction: (callback) => callback(tx) }, 7, {
    sendConfirmationEmail: async () => ({ outcome: "SKIPPED_NO_RECIPIENT", bookingId: 7 }),
  });
  assert.equal(result.status, "CONFIRMED");
  assert.equal(Object.hasOwn(result, "outcome"), false);
});
