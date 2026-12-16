import test from "node:test";
import assert from "node:assert/strict";
import {
  createDashboardBookingListHandlers,
} from "../src/controllers/dashboard.controller.js";
import {
  DASHBOARD_BOOKING_SELECT,
  dashboardBookingWhere,
  hotelCalendarDate,
  parseDashboardPagination,
} from "../src/services/dashboard.service.js";
import { staffStatsRoutes } from "../src/routes/dashboard.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const fixedNow = new Date("2026-09-01T18:30:00.000Z");

function booking(id, status = "CONFIRMED", overrides = {}) {
  return {
    id,
    bookingCode: `BOOK_${id}`,
    checkIn: new Date("2026-09-02T00:00:00.000Z"),
    checkOut: new Date("2026-09-02T00:00:00.000Z"),
    arrivalTime: null,
    status,
    guestType: "SELF",
    fullName: "Guest",
    phone: "0900000000",
    email: "guest@example.com",
    refundable: false,
    room: {
      id: 1,
      name: "101",
      roomType: {
        id: 2,
        name: "Standard",
        description: "Room",
        capacity: 2,
        basePrice: 100000,
        images: [],
        amenities: [],
      },
    },
    customer: {
      user: {
        id: 3,
        fullName: "Customer",
        email: "customer@example.com",
        phone: "0911111111",
        isActive: true,
        passwordHash: "DASHBOARD_PASSWORD_SENTINEL",
        resetTokens: [{ token: "RESET_SENTINEL" }],
      },
    },
    staff: null,
    invoice: null,
    review: null,
    cancelReason: null,
    housekeepingTasks: [],
    ...overrides,
  };
}

function response() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function client(rows) {
  const calls = [];
  return {
    calls,
    booking: {
      async findMany(args) {
        calls.push(["findMany", args]);
        const field = Object.hasOwn(args.where, "checkIn") ? "checkIn" : "checkOut";
        return rows
          .filter((row) => +row[field] === +args.where[field] && row.status !== "NO_SHOW")
          .sort((a, b) => a.id - b.id)
          .slice(args.skip, args.skip + args.take);
      },
      async count({ where }) {
        calls.push(["count", { where }]);
        const field = Object.hasOwn(where, "checkIn") ? "checkIn" : "checkOut";
        return rows.filter((row) => +row[field] === +where[field] && row.status !== "NO_SHOW").length;
      },
    },
  };
}

test("hotel date follows Asia/Ho_Chi_Minh across the UTC date boundary", () => {
  assert.equal(hotelCalendarDate(fixedNow).toISOString(), "2026-09-02T00:00:00.000Z");
  assert.deepEqual(dashboardBookingWhere("checkIn", fixedNow), {
    checkIn: new Date("2026-09-02T00:00:00.000Z"),
    status: { not: "NO_SHOW" },
  });
});

test("Dashboard pagination is strict, one-based, defaults to 1/10 and caps at 100", () => {
  assert.deepEqual(parseDashboardPagination({}), { page: 1, limit: 10, skip: 0 });
  assert.deepEqual(parseDashboardPagination({ page: "2", limit: "3" }), {
    page: 2, limit: 3, skip: 3,
  });
  for (const query of [
    { page: "0" }, { page: "-1" }, { page: "1.2" }, { page: "abc" },
    { limit: "0" }, { limit: "1x" }, { limit: "101" },
  ]) assert.throws(() => parseDashboardPagination(query), { code: "INVALID_PAGINATION" });
});

for (const [name, handlerName, field] of [
  ["check-ins", "getDashboardCheckins", "checkIn"],
  ["check-outs", "getDashboardCheckouts", "checkOut"],
]) {
  test(`${name} include every Java status except NO_SHOW and only today's date`, async () => {
    const statuses = ["PENDING", "CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "CANCELLED", "NO_SHOW"];
    const rows = statuses.map((status, index) => booking(index + 1, status));
    rows.push(booking(20, "CONFIRMED", { [field]: new Date("2026-09-01T00:00:00.000Z") }));
    rows.push(booking(21, "CONFIRMED", { [field]: new Date("2026-09-03T00:00:00.000Z") }));
    const db = client(rows);
    const handlers = createDashboardBookingListHandlers(db, { error() { assert.fail("unexpected log"); } }, () => fixedNow);
    const res = response();
    await handlers[handlerName]({ query: {}, user: { id: 1 } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data.map((item) => item.status), statuses.slice(0, -1));
    assert.deepEqual(res.body.pagination, {
      page: 1, limit: 10, total: 5, totalPages: 1, hasPrev: false, hasNext: false,
    });
    assert.equal(Array.isArray(res.body.data), true);
    assert.equal(res.body.data.items, undefined);
    assert.equal(res.body.data.meta, undefined);
    assert.deepEqual(db.calls[0][1].orderBy, { id: "asc" });
    assert.equal(db.calls[0][1].select, DASHBOARD_BOOKING_SELECT);
  });
}

test("safe Dashboard presenter excludes User credentials and raw relation graphs", async () => {
  const db = client([booking(1)]);
  const { getDashboardCheckouts } = createDashboardBookingListHandlers(
    db,
    { error() { assert.fail("unexpected log"); } },
    () => fixedNow,
  );
  const res = response();
  await getDashboardCheckouts({ query: {}, user: { id: 1 } }, res);
  const serialized = JSON.stringify(res.body);
  for (const forbidden of [
    "passwordHash", "DASHBOARD_PASSWORD_SENTINEL", "resetTokens", "RESET_SENTINEL",
  ]) assert.doesNotMatch(serialized, new RegExp(forbidden));
  assert.equal(res.body.data[0].customer.user, undefined);
  assert.deepEqual(Object.keys(res.body.data[0].customer).sort(), [
    "active", "email", "fullName", "id", "phone", "roleName",
  ]);
});

test("empty pages and invalid pagination use the canonical response contract", async () => {
  const handlers = createDashboardBookingListHandlers(
    client([]), { error() { assert.fail("validation must not log ERROR"); } }, () => fixedNow,
  );
  const empty = response();
  await handlers.getDashboardCheckins({ query: { page: "2", limit: "4" }, user: {} }, empty);
  assert.deepEqual(empty.body.data, []);
  assert.deepEqual(empty.body.pagination, {
    page: 2, limit: 4, total: 0, totalPages: 0, hasPrev: true, hasNext: false,
  });
  const invalid = response();
  await handlers.getDashboardCheckins({ query: { page: "bad" }, user: {} }, invalid);
  assert.equal(invalid.statusCode, 400);
});

test("canonical Dashboard list routes use the exact role policy", () => {
  const route = (router, path) => router.stack.find((layer) => layer.route?.path === path).route;
  for (const path of ["/checkins", "/checkouts"]) {
    const canonical = route(staffStatsRoutes, path);
    for (const candidate of [canonical]) {
      const roles = candidate.stack.flatMap((layer) => layer.handle.requiredRoles || []);
      assert.deepEqual(roles, ["ADMIN", "MANAGER", "RECEPTIONIST"]);
    }
  }
});

test("canonical statistics lists enforce the staff audience and Java role matrix", async () => {
  const route = staffStatsRoutes.stack.find((layer) => layer.route?.path === "/checkins").route;
  const authMiddleware = route.stack[0].handle;
  const roleMiddleware = route.stack.find((layer) => layer.handle.requiredRoles).handle;
  for (const roleName of ["ADMIN", "MANAGER", "RECEPTIONIST"]) {
    let nextCalled = false;
    await roleMiddleware({ user: { roleName } }, response(), () => { nextCalled = true; });
    assert.equal(nextCalled, true, `${roleName} should be allowed`);
  }
  for (const roleName of ["HOUSEKEEPING", "USER"]) {
    const res = response();
    await roleMiddleware({ user: { roleName } }, res, () => assert.fail("must deny"));
    assert.equal(res.statusCode, 403);
  }
  const anonymous = response();
  await authMiddleware({ headers: {} }, anonymous, () => assert.fail("must deny"));
  assert.equal(anonymous.statusCode, 401);
});

test("Swagger exposes canonical lists, no admin aliases, and the Review adapter", () => {
  for (const path of ["checkins", "checkouts"]) {
    const canonical = swaggerSpec.paths[`/api/staff/stats/${path}`].get;
    assert.equal(canonical.deprecated, undefined);
    assert.equal(swaggerSpec.paths[`/api/admin/dashboard/${path}`], undefined);
    assert.equal(canonical.parameters[1].schema.default, 10);
    assert.equal(canonical.responses[200].content["application/json"].schema.properties.data.type, "array");
    assert.ok(canonical.responses[200].content["application/json"].schema.properties.pagination);
  }
  assert.ok(swaggerSpec.paths["/api/staff/stats/reviews"].get);
});

test("all Dashboard query responses are presenter/scalar based and controllers use response helpers", async () => {
  const source = await import("node:fs/promises").then(({ readFile }) =>
    readFile(new URL("../src/controllers/dashboard.controller.js", import.meta.url), "utf8"));
  assert.doesNotMatch(source, /customer:\s*\{\s*include:\s*\{\s*user:\s*true/s);
  assert.doesNotMatch(source, /return\s+success\(res,\s*\{\s*items,\s*meta:/s);
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
});
