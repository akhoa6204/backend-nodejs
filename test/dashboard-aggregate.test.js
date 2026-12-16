import test from "node:test";
import assert from "node:assert/strict";
import {
  createDashboardAggregateHandlers,
} from "../src/controllers/dashboard.controller.js";
import {
  dashboardDateContext,
  dashboardMonthDateRange,
  getDashboardBookingStats,
  getDashboardOccupancy,
  getDashboardOverview,
  getDashboardRevenue,
  parseDashboardYearMonth,
} from "../src/services/dashboard.service.js";
import { staffStatsRoutes } from "../src/routes/dashboard.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const now = new Date("2026-09-01T18:30:00.000Z"); // 2026-09-02 in Vietnam

function response() {
  return {
    statusCode: null, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test("Dashboard date context uses Vietnam calendar, Monday week, and field-specific boundaries", () => {
  const range = dashboardDateContext(now);
  assert.equal(range.today.toISOString(), "2026-09-02T00:00:00.000Z");
  assert.equal(range.weekDateTimeStart.toISOString(), "2026-08-30T17:00:00.000Z");
  assert.equal(range.weekDateTimeEnd.toISOString(), "2026-09-06T17:00:00.000Z");
  assert.equal(range.monthDateStart.toISOString(), "2026-09-01T00:00:00.000Z");
  assert.equal(range.monthDateEnd.toISOString(), "2026-09-30T00:00:00.000Z");
  assert.equal(range.monthDateTimeStart.toISOString(), "2026-08-31T17:00:00.000Z");
  assert.equal(range.monthDateTimeEnd.toISOString(), "2026-09-30T17:00:00.000Z");
  assert.equal(range.tomorrowDateTime.toISOString(), "2026-09-02T17:00:00.000Z");
});

test("overview matches all six Java fields and uses Invoice rather than Payment revenue", async () => {
  const calls = [];
  const client = {
    booking: { count: async (args) => { calls.push(["booking", args]); return 6; } },
    room: { count: async (args) => { calls.push(["room", args]); return args ? 3 : 4; } },
    invoice: { findMany: async (args) => {
      calls.push(["invoice", args]);
      return [{ subtotal: "120.00", discountAmount: "20.00" }, { subtotal: 80, discountAmount: 5 }];
    } },
    user: { count: async (args) => { calls.push(["user", args]); return 2; } },
  };
  assert.deepEqual(await getDashboardOverview(client, now), {
    todayBookings: 6,
    totalRooms: 4,
    availableRooms: 3,
    occupancyPct: 25,
    weekRevenue: 175,
    newCustomers: 2,
  });
  assert.deepEqual(calls.find(([kind]) => kind === "booking")[1], {
    where: {
      checkIn: new Date("2026-09-02T00:00:00.000Z"),
      status: { not: "NO_SHOW" },
    },
  });
  assert.deepEqual(calls.filter(([kind]) => kind === "room")[1][1], {
    where: {
      isActive: true,
      bookings: { none: {
        checkIn: { lt: new Date("2026-09-02T00:00:00.000Z") },
        checkOut: { gt: new Date("2026-09-02T00:00:00.000Z") },
        status: { notIn: ["CANCELLED", "CHECKED_OUT", "NO_SHOW"] },
      } },
    },
  });
  const invoiceWhere = calls.find(([kind]) => kind === "invoice")[1].where;
  assert.equal(invoiceWhere.status, "DONE");
  assert.deepEqual(invoiceWhere.paidAt, {
    gte: new Date("2026-08-30T17:00:00.000Z"),
    lt: new Date("2026-09-06T17:00:00.000Z"),
  });
  assert.deepEqual(calls.find(([kind]) => kind === "user")[1].where, {
    type: "CUSTOMER",
    createdAt: {
      gte: new Date("2026-08-31T17:00:00.000Z"),
      lte: new Date("2026-09-02T17:00:00.000Z"),
    },
  });
  assert.equal(client.payment, undefined);
});

test("occupancy counts distinct rooms, not room nights, and uses Java exclusions", async () => {
  const calls = [];
  const client = {
    room: { count: async () => 3 },
    booking: { findMany: async (args) => { calls.push(args); return [{ roomId: 1 }, { roomId: 2 }]; } },
    invoice: { findMany: async (args) => { calls.push(args); return [{ subtotal: 100, discountAmount: 10 }]; } },
  };
  assert.deepEqual(await getDashboardOccupancy(client, now), {
    totalRevenue: 90,
    totalRevenueDeltaPct: 0,
    occupancyPct: 67,
    occupancyDeltaPct: 0,
  });
  assert.deepEqual(calls[0], {
    where: {
      checkIn: { lte: new Date("2026-09-30T00:00:00.000Z") },
      checkOut: { gte: new Date("2026-09-01T00:00:00.000Z") },
      status: { notIn: ["CANCELLED", "CHECKED_OUT", "NO_SHOW"] },
    },
    distinct: ["roomId"],
    select: { roomId: true },
  });
  assert.equal(calls[1].where.status, "DONE");
});

test("occupancy zero-room result is finite and keeps Java zero deltas", async () => {
  const result = await getDashboardOccupancy({
    room: { count: async () => 0 },
    booking: { findMany: async () => [] },
    invoice: { findMany: async () => [] },
  }, now);
  assert.deepEqual(result, {
    totalRevenue: 0, totalRevenueDeltaPct: 0, occupancyPct: 0, occupancyDeltaPct: 0,
  });
});

test("revenue returns exactly six oldest-to-newest months including zero months", async () => {
  const calls = [];
  const client = { invoice: { findMany: async (args) => {
    calls.push(args);
    return calls.length === 3
      ? [{ subtotal: "50.00", discountAmount: "5.00" }]
      : [];
  } } };
  const result = await getDashboardRevenue(client, now);
  assert.deepEqual(result.months.map(({ month, label }) => [month, label]), [
    ["2026-04", "T4"], ["2026-05", "T5"], ["2026-06", "T6"],
    ["2026-07", "T7"], ["2026-08", "T8"], ["2026-09", "T9"],
  ]);
  assert.deepEqual(result.months.map(({ revenue }) => revenue), [0, 0, 45, 0, 0, 0]);
  assert.equal(calls.length, 6);
  assert.equal(calls.every((call) => call.where.status === "DONE"), true);
  assert.equal(calls.every((call) => call.select.subtotal && call.select.discountAmount), true);
});

test("YearMonth parser is strict and current-month default is hotel-local", () => {
  for (const value of ["2026-01", "2026-09", "2026-12"])
    assert.deepEqual(parseDashboardYearMonth(value), { year: 2026, month: Number(value.slice(5)) });
  assert.deepEqual(parseDashboardYearMonth(undefined, now), { year: 2026, month: 9 });
  for (const value of ["2026-1", "2026-00", "2026-13", "2026/09", "2026-09-01", "abc", "", " "])
    assert.throws(() => parseDashboardYearMonth(value), { code: "INVALID_MONTH" });
  assert.deepEqual(dashboardMonthDateRange({ year: 2026, month: 12 }), {
    start: new Date("2026-12-01T00:00:00.000Z"),
    end: new Date("2027-01-01T00:00:00.000Z"),
  });
});

test("monthly Booking statistics use Java status matrix, boundaries, and rounding", async () => {
  const calls = [];
  const values = [6, 3, 2];
  const client = { booking: { count: async (args) => { calls.push(args); return values[calls.length - 1]; } } };
  assert.deepEqual(await getDashboardBookingStats(client, "2026-09", now), {
    month: "2026-09", total: 6, success: 3, cancelled: 2, cancelRate: 33,
  });
  const dateWhere = {
    checkIn: {
      gte: new Date("2026-09-01T00:00:00.000Z"),
      lt: new Date("2026-10-01T00:00:00.000Z"),
    },
  };
  assert.deepEqual(calls[0], { where: dateWhere });
  assert.deepEqual(calls[1].where.status, { in: ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"] });
  assert.equal(calls[2].where.status, "CANCELLED");
  assert.deepEqual(await getDashboardBookingStats({ booking: { count: async () => 0 } }, "2026-10", now), {
    month: "2026-10", total: 0, success: 0, cancelled: 0, cancelRate: 0,
  });
});

test("invalid month is HTTP 400 without database access or ERROR logging", async () => {
  let accessed = false;
  let logged = false;
  const handlers = createDashboardAggregateHandlers(
    { booking: { count: async () => { accessed = true; } } },
    { error() { logged = true; } },
    () => now,
  );
  const res = response();
  await handlers.getMonthlyBookingStats({ query: { month: "2026-13" }, user: { id: 1 } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(accessed, false);
  assert.equal(logged, false);
});

test("canonical aggregate routes use the exact role policy", () => {
  const route = (router, path) => router.stack.find((layer) => layer.route?.path === path).route;
  for (const [canonicalPath, roles] of [
    ["/overview", ["ADMIN", "MANAGER", "RECEPTIONIST"]],
    ["/occupancy", ["ADMIN", "MANAGER"]],
    ["/revenue", ["ADMIN", "MANAGER"]],
    ["/bookings", ["ADMIN", "MANAGER"]],
  ]) {
    const canonical = route(staffStatsRoutes, canonicalPath);
    for (const candidate of [canonical]) {
      assert.deepEqual(
        candidate.stack.flatMap((layer) => layer.handle.requiredRoles || []),
        roles,
      );
    }
  }
});

test("aggregate RBAC allows only the exact Java staff audiences", async () => {
  const route = (path) => staffStatsRoutes.stack.find((layer) => layer.route?.path === path).route;
  for (const [path, allowed] of [
    ["/overview", ["ADMIN", "MANAGER", "RECEPTIONIST"]],
    ["/occupancy", ["ADMIN", "MANAGER"]],
    ["/revenue", ["ADMIN", "MANAGER"]],
    ["/bookings", ["ADMIN", "MANAGER"]],
  ]) {
    const current = route(path);
    const auth = current.stack[0].handle;
    const role = current.stack.find((layer) => layer.handle.requiredRoles).handle;
    for (const roleName of ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING", "USER"]) {
      const res = response();
      let passed = false;
      await role({ user: { roleName } }, res, () => { passed = true; });
      assert.equal(passed, allowed.includes(roleName), `${path} ${roleName}`);
      if (!passed) assert.equal(res.statusCode, 403);
    }
    const anonymous = response();
    await auth({ headers: {} }, anonymous, () => assert.fail("anonymous must not pass"));
    assert.equal(anonymous.statusCode, 401);
  }
});

test("Swagger documents exact canonical aggregate schemas without admin aliases", () => {
  for (const [canonical, legacy, schema] of [
    ["overview", "summary", "DashboardOverview"],
    ["occupancy", "monthly-kpis", "DashboardOccupancy"],
    ["revenue", "monthly-revenue", "DashboardRevenue"],
    ["bookings", "monthly-booking-stats", "DashboardBookingStats"],
  ]) {
    const current = swaggerSpec.paths[`/api/staff/stats/${canonical}`].get;
    assert.equal(current.deprecated, undefined);
    assert.equal(swaggerSpec.paths[`/api/admin/dashboard/${legacy}`], undefined);
    assert.equal(
      current.responses[200].content["application/json"].schema.properties.data.$ref,
      `#/components/schemas/${schema}`,
    );
  }
  assert.equal(swaggerSpec.paths["/api/staff/stats/revenue"].get.parameters, undefined);
  const bookings = swaggerSpec.paths["/api/staff/stats/bookings"].get;
  assert.equal(bookings.parameters[0].name, "month");
  assert.ok(bookings.responses[400]);
  assert.deepEqual(
    Object.keys(swaggerSpec.components.schemas.DashboardOverview.properties),
    ["todayBookings", "totalRooms", "availableRooms", "occupancyPct", "weekRevenue", "newCustomers"],
  );
});
