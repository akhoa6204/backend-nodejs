import assert from "node:assert/strict";
import test from "node:test";

import {
  createOwnedReview,
  createOwnedReviewInTransaction,
  parseReviewCreateBody,
} from "../src/services/review.service.js";

const input = parseReviewCreateBody({
  overall: 5,
  amenities: 4,
  cleanliness: 5,
  comfort: 4,
  locationScore: 5,
  valueForMoney: 4,
  hygiene: 5,
  comment: "Concurrency proof",
});

function txFixture({ booking = { id: 9, status: "CHECKED_OUT" }, review = null } = {}) {
  const calls = [];
  const tx = {
    async $queryRaw(strings, ...values) {
      calls.push(["lock", strings.join("?"), values]);
      return [{ id: 9 }];
    },
    booking: {
      async findFirst(args) {
        calls.push(["booking", args]);
        return booking;
      },
    },
    review: {
      async findUnique(args) {
        calls.push(["review", args]);
        return review;
      },
      async create(args) {
        calls.push(["create", args]);
        return { id: 17 };
      },
    },
  };
  return { tx, calls };
}

test("Review create locks Booking before authoritative ownership, lifecycle, existence, and insert", async () => {
  const { tx, calls } = txFixture();
  await createOwnedReviewInTransaction(tx, { userId: 22, bookingId: 9, input });
  assert.deepEqual(calls.map(([name]) => name), ["lock", "booking", "review", "create"]);
  assert.match(calls[0][1], /SELECT id FROM Booking WHERE id = \? FOR UPDATE/);
  assert.deepEqual(calls[0][2], [9]);
  assert.deepEqual(calls[1][1].where, { id: 9, customer: { userId: 22 } });
  assert.deepEqual(calls[2][1].where, { bookingId: 9 });
});

test("Review create owns one READ COMMITTED transaction and never falls back to global client queries", async () => {
  const { tx, calls } = txFixture();
  let transactions = 0;
  const client = {
    booking: { findFirst() { throw new Error("global booking query"); } },
    review: { create() { throw new Error("global review query"); } },
    async $transaction(callback, options) {
      transactions += 1;
      assert.deepEqual(options, { isolationLevel: "ReadCommitted" });
      return callback(tx);
    },
  };
  await createOwnedReview(client, { userId: 22, bookingId: 9, input });
  assert.equal(transactions, 1);
  assert.deepEqual(calls.map(([name]) => name), ["lock", "booking", "review", "create"]);
});

test("missing, cross-owner, and every ineligible lifecycle state are decided after Booking lock", async () => {
  for (const booking of [null, ...["PENDING", "CONFIRMED", "CHECKED_IN", "CANCELLED", "NO_SHOW"]
    .map((status) => ({ id: 9, status }))]) {
    const { tx, calls } = txFixture({ booking });
    await assert.rejects(
      createOwnedReviewInTransaction(tx, { userId: 22, bookingId: 9, input }),
      booking ? { code: "BOOKING_NOT_CHECKED_OUT", status: 409 } : {
        code: "BOOKING_NOT_FOUND", status: 404,
      },
    );
    assert.equal(calls[0][0], "lock");
    assert.equal(calls[1][0], "booking");
    assert.equal(calls.some(([name]) => name === "create"), false);
  }
});

test("existing Review is checked only after locked Booking validation and returns safe conflict", async () => {
  const { tx, calls } = txFixture({ review: { id: 17 } });
  await assert.rejects(
    createOwnedReviewInTransaction(tx, { userId: 22, bookingId: 9, input }),
    { code: "REVIEW_ALREADY_EXISTS", status: 409 },
  );
  assert.deepEqual(calls.map(([name]) => name), ["lock", "booking", "review"]);
});
