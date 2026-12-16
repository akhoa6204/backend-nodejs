import assert from "node:assert/strict";
import test from "node:test";

import {
  createOwnedReview,
  getPublicReviewOverview,
  getStaffReviewStats,
  listPublicReviews,
  parseReviewActiveBody,
  parseReviewCreateBody,
  updateReviewActive,
} from "../src/services/review.service.js";
import {
  create,
  createReviewWriteHandlers,
  updateActive,
} from "../src/controllers/review.controller.js";
import { bookingsRouter } from "../src/routes/booking.routes.js";
import { reviewsRouter, staffReviewsRouter } from "../src/routes/review.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const ratingFields = [
  "overall", "amenities", "cleanliness", "comfort",
  "locationScore", "valueForMoney", "hygiene",
];
const validBody = Object.freeze({
  overall: 5, amenities: 4, cleanliness: 5, comfort: 4,
  locationScore: 5, valueForMoney: 4, hygiene: 5,
  comment: "  Excellent stay  ",
});
const now = new Date("2026-09-06T01:00:00.000Z");
const bookingContext = {
  id: 9, bookingCode: "BK_9", status: "CHECKED_OUT", checkIn: now, checkOut: now,
  room: { id: 4, name: "401", roomType: { id: 2, name: "Deluxe" } },
};
const reviewResult = {
  id: 7, bookingId: 9, ...parseReviewCreateBody(validBody), isActive: true,
  status: "PUBLISHED", createdAt: now, updatedAt: now, booking: bookingContext,
};

function transactionClient(tx, onOptions = () => {}) {
  return {
    async $transaction(callback, options) {
      onOptions(options);
      return callback(tx);
    },
  };
}

function reviewTx(overrides = {}) {
  return {
    $queryRaw: async () => [{ id: 9 }],
    booking: {
      findFirst: async () => ({ id: 9, status: "CHECKED_OUT" }),
      ...overrides.booking,
    },
    review: {
      findUnique: async () => null,
      create: async () => reviewResult,
      ...overrides.review,
    },
  };
}

function route(router, method, path) {
  return router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);
}

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

test("canonical create body requires exactly seven integer ratings and a trimmed comment", () => {
  assert.deepEqual(parseReviewCreateBody(validBody), { ...validBody, comment: "Excellent stay" });
  for (const field of ratingFields) {
    const { [field]: omitted, ...missing } = validBody;
    assert.throws(() => parseReviewCreateBody(missing), { code: "REQUIRED_FIELD", status: 400 });
    for (const invalid of [0, 6, -1, 1.5, "5", null, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => parseReviewCreateBody({ ...validBody, [field]: invalid }),
        { code: "INVALID_RATING", status: 400 },
      );
    }
  }
});

test("comment and unknown persistence fields are rejected without coercion", () => {
  for (const comment of [undefined, null, "", "   ", 5, false]) {
    const body = { ...validBody };
    if (comment === undefined) delete body.comment;
    else body.comment = comment;
    assert.throws(() => parseReviewCreateBody(body), { status: 400 });
  }
  for (const field of ["bookingId", "status", "isActive", "active", "id", "createdAt", "customer", "unknown"]) {
    assert.throws(() => parseReviewCreateBody({ ...validBody, [field]: 1 }), {
      code: "UNKNOWN_FIELD", status: 400,
    });
  }
});

test("create scopes Booking ownership in one query and persists the complete active Review", async () => {
  const calls = [];
  const tx = reviewTx({
    booking: { findFirst: async (args) => { calls.push(["booking", args]); return { id: 9, status: "CHECKED_OUT" }; } },
    review: {
      findUnique: async (args) => { calls.push(["existing", args]); return null; },
      create: async (args) => { calls.push(["create", args]); return reviewResult; },
    },
  });
  const client = transactionClient(tx, (options) => {
    assert.deepEqual(options, { isolationLevel: "ReadCommitted" });
  });
  const result = await createOwnedReview(client, {
    userId: 22, bookingId: 9, input: parseReviewCreateBody(validBody),
  });
  assert.equal(result.id, 7);
  assert.deepEqual(calls[0][1].where, { id: 9, customer: { userId: 22 } });
  assert.deepEqual(calls[2][1].data, {
    bookingId: 9, ...parseReviewCreateBody(validBody), isActive: true,
  });
  assert.equal(Object.hasOwn(calls[2][1].data, "status"), false);
});

test("missing and cross-owner Bookings share 404 and every non-CHECKED_OUT state is 409", async () => {
  const missing = transactionClient(reviewTx({ booking: { findFirst: async () => null } }));
  await assert.rejects(
    createOwnedReview(missing, { userId: 22, bookingId: 9, input: parseReviewCreateBody(validBody) }),
    { code: "BOOKING_NOT_FOUND", status: 404 },
  );
  for (const status of ["PENDING", "CONFIRMED", "CHECKED_IN", "CANCELLED", "NO_SHOW"]) {
    const client = transactionClient(reviewTx({
      booking: { findFirst: async () => ({ id: 9, status }) },
    }));
    await assert.rejects(
      createOwnedReview(client, { userId: 22, bookingId: 9, input: parseReviewCreateBody(validBody) }),
      { code: "BOOKING_NOT_CHECKED_OUT", status: 409 },
    );
  }
});

test("sequential duplicate and P2002 loser return a safe 409", async () => {
  const input = parseReviewCreateBody(validBody);
  await assert.rejects(createOwnedReview(transactionClient(reviewTx({
    review: { findUnique: async () => ({ id: 7 }) },
  })), { userId: 22, bookingId: 9, input }), { code: "REVIEW_ALREADY_EXISTS", status: 409 });
  const raced = transactionClient(reviewTx({ review: {
    create: async () => { const error = new Error("unique details"); error.code = "P2002"; throw error; },
  } }));
  await assert.rejects(createOwnedReview(raced, { userId: 22, bookingId: 9, input }),
    { code: "REVIEW_ALREADY_EXISTS", message: "Review already exists", status: 409 });
});

test("canonical controller returns 201 with the safe owned presenter and expected errors do not log", async () => {
  const client = transactionClient(reviewTx());
  let logged = false;
  const handler = createReviewWriteHandlers(client, { error() { logged = true; } }).create;
  const res = response();
  await handler({ user: { id: 22 }, params: { bookingId: "9" }, body: validBody }, res);
  assert.equal(res.state.status, 201);
  assert.equal(res.state.body.data.active, true);
  assert.equal(res.state.body.data.booking.id, 9);
  assert.equal(JSON.stringify(res.state.body).includes("PUBLISHED"), false);
  assert.equal(logged, false);
});

test("invalid write path IDs are clean 400 responses without ERROR logging", async () => {
  let queried = false;
  let logged = false;
  const client = { booking: { findFirst: async () => { queried = true; } }, review: {} };
  const handlers = createReviewWriteHandlers(client, { error() { logged = true; } });
  for (const [handler, params, body] of [
    [handlers.create, { bookingId: "bad" }, validBody],
    [handlers.updateActive, { id: "bad" }, { active: false }],
  ]) {
    const res = response();
    await handler({ user: { id: 22 }, params, body }, res);
    assert.equal(res.state.status, 400);
  }
  assert.equal(queried, false);
  assert.equal(logged, false);
});

test("moderation body is exact boolean and updates only isActive", async () => {
  assert.deepEqual(parseReviewActiveBody({ active: false }), { active: false });
  for (const body of [{}, { active: null }, { active: "false" }, { active: 0 }, { active: 1 }, { active: true, status: "HIDDEN" }])
    assert.throws(() => parseReviewActiveBody(body), { status: 400 });

  const calls = [];
  const client = { review: {
    findUnique: async (args) => { calls.push(["find", args]); return { id: 7 }; },
    update: async (args) => { calls.push(["update", args]); return { ...reviewResult, isActive: false }; },
  } };
  const result = await updateReviewActive(client, { reviewId: 7, active: false });
  assert.equal(result.isActive, false);
  assert.deepEqual(calls[1][1].data, { isActive: false });
  for (const field of [...ratingFields, "comment", "bookingId", "status"])
    assert.equal(Object.hasOwn(calls[1][1].data, field), false);
});

test("moderation is idempotent and missing Review returns 404", async () => {
  let updates = 0;
  const client = { review: {
    findUnique: async () => ({ id: 7 }),
    update: async ({ data }) => { updates += 1; return { ...reviewResult, isActive: data.isActive }; },
  } };
  assert.equal((await updateReviewActive(client, { reviewId: 7, active: true })).isActive, true);
  assert.equal((await updateReviewActive(client, { reviewId: 7, active: true })).isActive, true);
  assert.equal(updates, 2);
  await assert.rejects(updateReviewActive({ review: { findUnique: async () => null } }, {
    reviewId: 999, active: false,
  }), { code: "REVIEW_NOT_FOUND", status: 404 });
});

test("active moderation immediately controls public visibility and staff counts", async () => {
  let current = { ...reviewResult };
  const visible = (where) => where?.isActive === undefined || current.isActive === where.isActive;
  const client = { review: {
    findUnique: async () => ({ id: current.id }),
    update: async ({ data }) => { current = { ...current, ...data }; return current; },
    findMany: async ({ where }) => visible(where) ? [current] : [],
    count: async ({ where } = {}) => visible(where) ? 1 : 0,
    aggregate: async ({ where }) => ({
      _avg: Object.fromEntries(ratingFields.map((field) => [field, visible(where) ? current[field] : null])),
      _count: { _all: visible(where) ? 1 : 0 },
    }),
  } };
  await updateReviewActive(client, { reviewId: 7, active: false });
  assert.equal((await listPublicReviews(client, { roomTypeId: 2, page: 1, limit: 10, skip: 0 })).total, 0);
  assert.deepEqual(await getPublicReviewOverview(client, 2), { avgOverall: 0, totalReviews: 0 });
  assert.equal((await getStaffReviewStats(client)).totalHiddenReviews, 1);
  await updateReviewActive(client, { reviewId: 7, active: true });
  assert.equal((await listPublicReviews(client, { roomTypeId: 2, page: 1, limit: 10, skip: 0 })).total, 1);
  assert.equal((await getStaffReviewStats(client)).totalActiveReviews, 1);
});

test("canonical Review write routes use exact handlers and RBAC", () => {
  const canonicalCreate = route(bookingsRouter, "post", "/:bookingId/review");
  assert.equal(canonicalCreate.route.stack.at(-1).handle, create);
  for (const layer of [canonicalCreate]) {
    const handles = layer.route.stack.map((item) => item.handle);
    assert.ok(handles.some((handle) => handle.requiredRoles?.includes("USER")));
    assert.ok(handles.some((handle) => handle.requiredPermission === "REVIEW_CREATE"));
  }
  const canonicalModeration = route(staffReviewsRouter, "patch", "/:id/active");
  assert.equal(canonicalModeration.route.stack.at(-1).handle, updateActive);
  for (const layer of [canonicalModeration]) {
    const handles = layer.route.stack.map((item) => item.handle);
    assert.ok(handles.some((handle) => handle.requiredPermission === "REVIEW_UPDATE"));
    assert.deepEqual(handles.find((handle) => handle.requiredRoles).requiredRoles,
      ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"]);
  }
});

test("Swagger exposes strict canonical writes and omits legacy writes", () => {
  const createOperation = swaggerSpec.paths["/api/bookings/{bookingId}/review"].post;
  assert.notEqual(createOperation.deprecated, true);
  assert.deepEqual(createOperation.security, [{ bearerAuth: [] }]);
  const createSchema = swaggerSpec.components.schemas.ReviewCreateRequest;
  assert.deepEqual(createSchema.required, [...ratingFields, "comment"]);
  assert.equal(createSchema.additionalProperties, false);
  for (const field of ratingFields) {
    assert.equal(createSchema.properties[field].type, "integer");
    assert.equal(createSchema.properties[field].minimum, 1);
    assert.equal(createSchema.properties[field].maximum, 5);
  }
  assert.equal(swaggerSpec.paths["/api/staff/reviews/{id}/active"].patch.deprecated, undefined);
  assert.equal(swaggerSpec.paths["/api/reviews"].post, undefined);
  assert.equal(swaggerSpec.paths["/api/reviews/{id}"].patch, undefined);
  assert.deepEqual(swaggerSpec.components.schemas.ReviewActiveRequest.required, ["active"]);
});
