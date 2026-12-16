import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  getOwnedReview, getPublicReviewOverview, getStaffReviewStats,
  listOwnedReviews, listPublicReviews, listStaffReviews,
  parseReviewId, parseReviewPagination, presentOwnedReview,
  presentPublicReview, presentStaffReview, publicReviewWhere,
} from "../src/services/review.service.js";
import {
  createReviewReadHandlers, getMine, listMine, listPublic,
  listStaff, publicOverview, staffStats,
} from "../src/controllers/review.controller.js";
import { reviewsRouter, staffReviewsRouter } from "../src/routes/review.routes.js";
import { meRouter } from "../src/routes/auth.routes.js";
import { roomTypeRoute } from "../src/routes/room-type.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const now = new Date("2026-09-05T10:00:00.000Z");
const booking = {
  id: 9, bookingCode: "BK_9", status: "CHECKED_OUT", checkIn: now, checkOut: now,
  room: { id: 4, name: "401", roomType: { id: 2, name: "Deluxe" } },
  customer: { user: { fullName: "Nguyen Van An", email: "secret@example.test", phone: "0900000000" } },
};
const review = {
  id: 7, bookingId: 9, overall: 5, amenities: null, cleanliness: 4,
  comfort: 4, locationScore: 5, valueForMoney: null, hygiene: 5,
  comment: null, isActive: true, status: "HIDDEN", createdAt: now, updatedAt: now,
  booking,
};

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

function route(router, method, path) {
  return router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);
}

function finalHandler(router, method, path) {
  return route(router, method, path)?.route.stack.at(-1)?.handle;
}

test("Review and Room Type IDs plus pagination are strict positive integers", () => {
  assert.equal(parseReviewId("7"), 7);
  assert.deepEqual(parseReviewPagination({}), { page: 1, limit: 10, skip: 0 });
  assert.deepEqual(parseReviewPagination({ page: "2", limit: "25" }), { page: 2, limit: 25, skip: 25 });
  for (const value of [0, -1, 1.5, "1.5", "x", "", Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => parseReviewId(value));
  for (const query of [{ page: "0" }, { page: "1.5" }, { page: "x" }, { limit: "0" }, { limit: "2.5" }, { limit: "101" }])
    assert.throws(() => parseReviewPagination(query));
});

test("public query traverses Booking Room RoomType and uses active rather than status", async () => {
  assert.deepEqual(publicReviewWhere(2), { isActive: true, booking: { room: { roomTypeId: 2 } } });
  const calls = [];
  const client = { review: {
    findMany: async (args) => { calls.push(["rows", args]); return [review]; },
    count: async (args) => { calls.push(["count", args]); return 1; },
  } };
  const result = await listPublicReviews(client, { roomTypeId: 2, page: 1, limit: 10, skip: 0 });
  assert.equal(result.total, 1);
  assert.deepEqual(calls[0][1].orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
  assert.equal(JSON.stringify(calls).includes('"status"'), false);
  assert.equal(JSON.stringify(calls).includes('"roomTypeId":2'), true);
});

test("public presenter masks identity and excludes PII, relations, visibility and status", () => {
  const value = presentPublicReview(review);
  assert.equal(value.displayName, "N*** V*** A***");
  assert.equal(value.amenities, null);
  const serialized = JSON.stringify(value);
  for (const forbidden of ["secret@example.test", "0900000000", '"booking"', '"bookingId"', '"isActive"', '"status"', '"customer"', '"user"'])
    assert.equal(serialized.includes(forbidden), false, forbidden);
});

test("owned and staff presenters are explicit safe context DTOs", () => {
  const owned = presentOwnedReview(review);
  const staff = presentStaffReview(review);
  assert.equal(owned.bookingId, 9);
  assert.equal(owned.active, true);
  assert.equal(owned.booking.checkInDate, now);
  assert.equal(staff.reviewerName, "Nguyen Van An");
  for (const value of [owned, staff]) {
    const serialized = JSON.stringify(value);
    assert.equal(serialized.includes("secret@example.test"), false);
    assert.equal(serialized.includes("0900000000"), false);
    assert.equal(Object.hasOwn(value, "status"), false);
    assert.equal(Object.hasOwn(value, "isActive"), false);
  }
});

test("owned reads scope through Customer.userId and detail masks cross-owner as missing", async () => {
  const calls = [];
  const client = { review: {
    findMany: async (args) => { calls.push(args); return [review]; }, count: async () => 1,
    findFirst: async (args) => { calls.push(args); return null; },
  } };
  await listOwnedReviews(client, { userId: 22, page: 1, limit: 10, skip: 0 });
  assert.deepEqual(calls[0].where, { booking: { customer: { userId: 22 } } });
  await assert.rejects(getOwnedReview(client, { userId: 22, reviewId: 7 }),
    { code: "REVIEW_NOT_FOUND", status: 404 });
  assert.deepEqual(calls[1].where, { id: 7, booking: { customer: { userId: 22 } } });
});

test("staff list is global, stable and does not inherit public visibility", async () => {
  let rowsArgs;
  const client = { review: {
    findMany: async (args) => { rowsArgs = args; return [review]; },
    count: async () => 1,
  } };
  await listStaffReviews(client, { page: 1, limit: 10, skip: 0 });
  assert.equal(rowsArgs.where, undefined);
  assert.deepEqual(rowsArgs.orderBy, { id: "desc" });
});

test("public overview is active-only, overall-only and zero-compatible", async () => {
  const args = [];
  const client = { review: { aggregate: async (value) => {
    args.push(value); return { _avg: { overall: null }, _count: { _all: 0 } };
  } } };
  assert.deepEqual(await getPublicReviewOverview(client, 2), { avgOverall: 0, totalReviews: 0 });
  assert.deepEqual(args[0]._avg, { overall: true });
  assert.deepEqual(args[0].where, publicReviewWhere(2));
});

test("staff stats match all Java active averages and active/hidden counts", async () => {
  const client = { review: {
    aggregate: async () => ({ _avg: { overall: 4.5, amenities: null, cleanliness: 4, comfort: 3, locationScore: 5, valueForMoney: null, hygiene: 4 } }),
    count: async ({ where }) => where.isActive ? 6 : 2,
  } };
  assert.deepEqual(await getStaffReviewStats(client), {
    avgOverall: 4.5, avgAmenities: 0, avgCleanliness: 4, avgComfort: 3,
    avgLocationScore: 5, avgValueForMoney: 0, avgHygiene: 4,
    totalActiveReviews: 6, totalHiddenReviews: 2,
  });
});

test("paginated controller returns array data and top-level empty pagination", async () => {
  const client = { review: { findMany: async () => [], count: async () => 0 } };
  const handler = createReviewReadHandlers(client, { error() { assert.fail("expected error log"); } }).listPublic;
  const res = response();
  await handler({ params: { roomTypeId: "2" }, query: {} }, res);
  assert.deepEqual(res.state, { status: 200, body: {
    success: true, message: "OK", data: [],
    pagination: { page: 1, limit: 10, total: 0, totalPages: 0, hasPrev: false, hasNext: false },
  } });
});

test("invalid read input is 400 without Prisma access or ERROR logging", async () => {
  let queried = false; let logged = false;
  const client = { review: { findMany: async () => { queried = true; }, count: async () => { queried = true; } } };
  const handler = createReviewReadHandlers(client, { error() { logged = true; } }).listPublic;
  const res = response();
  await handler({ params: { roomTypeId: "junk" }, query: {} }, res);
  assert.equal(res.state.status, 400);
  assert.equal(queried, false);
  assert.equal(logged, false);
});

test("canonical public, owned and staff routes use safe shared handlers", () => {
  assert.equal(finalHandler(roomTypeRoute, "get", "/:roomTypeId/reviews"), listPublic);
  assert.equal(finalHandler(roomTypeRoute, "get", "/:roomTypeId/reviews/overview"), publicOverview);
  assert.equal(finalHandler(roomTypeRoute, "get", "/:id/review-stats"), undefined);
  assert.equal(finalHandler(meRouter, "get", "/reviews"), undefined);
  assert.equal(finalHandler(meRouter, "get", "/reviews/:id"), undefined);
  assert.equal(finalHandler(reviewsRouter, "get", "/"), listMine);
  assert.equal(finalHandler(reviewsRouter, "get", "/:id"), getMine);
  assert.equal(finalHandler(staffReviewsRouter, "get", "/"), listStaff);
  assert.equal(finalHandler(staffReviewsRouter, "get", "/stats"), staffStats);
  assert.equal(finalHandler(reviewsRouter, "get", "/stats"), undefined);
});

test("canonical owned and staff routes enforce REVIEW_READ policy", () => {
  for (const [router, path, role] of [
    [reviewsRouter, "/", "USER"], [reviewsRouter, "/:id", "USER"],
  ]) {
    const handles = route(router, "get", path).route.stack.map((entry) => entry.handle);
    assert.ok(handles.some((handle) => handle.requiredRoles?.includes(role)));
    assert.ok(handles.some((handle) => handle.requiredPermission === "REVIEW_READ"));
  }
  for (const [router, path] of [[staffReviewsRouter, "/"], [staffReviewsRouter, "/stats"]]) {
    const handles = route(router, "get", path).route.stack.map((entry) => entry.handle);
    const roleGate = handles.find((handle) => handle.requiredRoles);
    assert.deepEqual(roleGate.requiredRoles, ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"]);
    assert.ok(handles.some((handle) => handle.requiredPermission === "REVIEW_READ"));
  }
});

test("Swagger exposes canonical Review reads and omits deprecated aliases", () => {
  for (const path of ["/api/room-types/{roomTypeId}/reviews", "/api/room-types/{roomTypeId}/reviews/overview"])
    assert.equal(swaggerSpec.paths[path].get.security, undefined);
  for (const path of ["/api/reviews", "/api/reviews/{id}", "/api/staff/reviews", "/api/staff/reviews/stats"])
    assert.deepEqual(swaggerSpec.paths[path].get.security, [{ bearerAuth: [] }]);
  for (const path of ["/api/reviews", "/api/reviews/{id}"])
    assert.notEqual(swaggerSpec.paths[path].get.deprecated, true);
  for (const path of ["/api/me/reviews", "/api/me/reviews/{id}", "/api/reviews/stats", "/api/room-types/{id}/review-stats"])
    assert.equal(swaggerSpec.paths[path], undefined);
  const list = swaggerSpec.paths["/api/staff/reviews"].get.responses[200]
    .content["application/json"].schema;
  assert.equal(list.properties.data.type, "array");
  assert.ok(list.properties.pagination);
});

test("obsolete RoomType controller no longer references removed Review relations", async () => {
  const source = await readFile("src/controllers/room-type.controller.js", "utf8");
  assert.doesNotMatch(source, /prisma\.review|Review\.room|Review\.user|Review\.customer/);
});
