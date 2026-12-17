import test from "node:test";
import assert from "node:assert/strict";
import { parseReviewReplyBody, presentPublicReview, presentStaffReview, replyToReview } from "../src/services/review.service.js";

const row = {
  id: 3, bookingId: 9, overall: 5, amenities: null, cleanliness: null, comfort: null, locationScore: null,
  valueForMoney: null, hygiene: null, comment: "Tốt", isActive: true, reply: null, repliedAt: null,
  createdAt: new Date("2027-01-01T00:00:00Z"), updatedAt: new Date("2027-01-01T00:00:00Z"),
  booking: { id: 9, bookingCode: "B9", status: "CHECKED_OUT", checkIn: new Date(), checkOut: new Date(), room: { id: 1, name: "101", roomType: { id: 1, name: "Deluxe" } }, customer: { user: { fullName: "Nguyen Van A" } } },
};

test("reply body: trims text, null removes, empty and extra fields rejected", () => {
  assert.deepEqual(parseReviewReplyBody({ reply: "  Cảm ơn  " }), { reply: "Cảm ơn" });
  assert.deepEqual(parseReviewReplyBody({ reply: null }), { reply: null });
  assert.throws(() => parseReviewReplyBody({ reply: "   " }), /không được để trống/);
  assert.throws(() => parseReviewReplyBody({ reply: "x".repeat(2001) }), /tối đa 2000/);
  assert.throws(() => parseReviewReplyBody({ reply: "a", extra: 1 }));
});

test("replyToReview stores the reply with time and author, or clears it", async () => {
  let data;
  const client = { review: {
    findUnique: async () => ({ id: 3 }),
    update: async (args) => { data = args.data; return { ...row, ...args.data }; },
  } };
  const now = new Date("2027-01-02T03:00:00Z");
  const saved = await replyToReview(client, { reviewId: 3, reply: "Cảm ơn", actorId: 7, now });
  assert.deepEqual(data, { reply: "Cảm ơn", repliedAt: now, repliedById: 7 });
  assert.deepEqual(presentStaffReview(saved).reply, { content: "Cảm ơn", repliedAt: now });
  assert.deepEqual(presentPublicReview(saved).reply, { content: "Cảm ơn", repliedAt: now });
  await replyToReview(client, { reviewId: 3, reply: null });
  assert.deepEqual(data, { reply: null, repliedAt: null, repliedById: null });
});

test("replyToReview returns 404 for a missing review", async () => {
  const client = { review: { findUnique: async () => null } };
  await assert.rejects(replyToReview(client, { reviewId: 1, reply: "x" }), (error) => error.status === 404);
});

test("reviews without a reply present reply as null", () => {
  assert.equal(presentPublicReview(row).reply, null);
});
