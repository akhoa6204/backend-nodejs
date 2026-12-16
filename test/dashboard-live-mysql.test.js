import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma, PrismaClient } from "@prisma/client";

import { app } from "../src/app.js";
import { createAccessToken } from "../src/services/auth-token.service.js";
import {
  dashboardDateContext,
  getDashboardBookingStats,
  getDashboardOccupancy,
  getDashboardOverview,
  getDashboardRevenue,
} from "../src/services/dashboard.service.js";

const LIVE = process.env.RUN_LIVE_MYSQL_DASHBOARD === "1";
const liveTest = (name, fn) => test(name, { skip: !LIVE }, fn);
const prisma = new PrismaClient();
const prefix = `PHASE144_${randomUUID().replaceAll("-", "")}`;
const fixedNow = new Date("2042-09-02T03:00:00.000Z");
const ids = { users: [], customers: [], rooms: [], bookings: [], invoices: [], roomType: null };
const tokens = {};
const money = (value) => new Prisma.Decimal(value);
let server;
let baseUrl;

function date(value) {
  return new Date(`${value}T00:00:00.000Z`);
}

async function createRoom(label, data = {}) {
  const room = await prisma.room.create({ data: {
    name: `${prefix}_${label}_ROOM`, roomTypeId: ids.roomType,
    status: "VACANT_CLEAN", ...data,
  } });
  ids.rooms.push(room.id);
  return room;
}

async function createBooking(label, roomId, {
  checkIn = date("2042-09-02"), checkOut = date("2042-09-03"),
  status = "PENDING", customerId = null,
} = {}) {
  const booking = await prisma.booking.create({ data: {
    bookingCode: `${prefix}_${label}_BOOK`, roomId, customerId, checkIn, checkOut,
    fullName: `${prefix} Guest`, phone: "0900000000", email: `${prefix.toLowerCase()}@example.test`,
    guestType: customerId ? "SELF" : "OTHER", status,
  } });
  ids.bookings.push(booking.id);
  return booking;
}

async function createInvoice(label, paidAt, {
  status = "DONE", subtotal = "10.10", discountAmount = "0.10",
} = {}) {
  const room = await createRoom(`INV_${label}`);
  const booking = await createBooking(`INV_${label}`, room.id, {
    checkIn: date("2040-01-01"), checkOut: date("2040-01-02"), status: "CANCELLED",
  });
  const invoice = await prisma.invoice.create({ data: {
    invoiceCode: `${prefix}_${label}_INV`, bookingId: booking.id, status,
    subtotal: money(subtotal), discountAmount: money(discountAmount),
    remainingAmount: money(0), discount: money(discountAmount), tax: money(0),
    paidAmount: money(subtotal).minus(discountAmount), paidAt,
  } });
  ids.invoices.push(invoice.id);
  return invoice;
}

async function createUser(label, {
  type = "CUSTOMER", createdAt, staff, withCustomer = false,
  passwordHash = `${prefix}_PASSWORD_SENTINEL`,
} = {}) {
  const user = await prisma.user.create({ data: {
    fullName: `${prefix} ${label}`, email: `${prefix.toLowerCase()}_${label.toLowerCase()}@example.test`,
    phone: "0911111111", passwordHash, type, ...(createdAt ? { createdAt } : {}),
    ...(staff ? { staff: { create: staff } } : {}),
    ...(withCustomer ? { customer: { create: {} } } : {}),
  }, include: { staff: true, customer: true } });
  ids.users.push(user.id);
  if (user.customer) ids.customers.push(user.customer.id);
  return user;
}

async function request(path, token) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: response.status, body: await response.json() };
}

async function cleanup() {
  if (server) await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
  await prisma.passwordResetToken.deleteMany({ where: { userId: { in: ids.users } } });
  await prisma.invoice.deleteMany({ where: { id: { in: ids.invoices } } });
  await prisma.booking.deleteMany({ where: { id: { in: ids.bookings } } });
  await prisma.room.deleteMany({ where: { id: { in: ids.rooms } } });
  if (ids.roomType) await prisma.roomType.deleteMany({ where: { id: ids.roomType } });
  await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
  assert.equal(await prisma.invoice.count({ where: { invoiceCode: { startsWith: prefix } } }), 0);
  assert.equal(await prisma.booking.count({ where: { bookingCode: { startsWith: prefix } } }), 0);
  assert.equal(await prisma.room.count({ where: { name: { startsWith: prefix } } }), 0);
  assert.equal(await prisma.roomType.count({ where: { name: { startsWith: prefix } } }), 0);
  assert.equal(await prisma.user.count({ where: { email: { startsWith: prefix.toLowerCase() } } }), 0);
  assert.equal(await prisma.customer.count({ where: { id: { in: ids.customers } } }), 0);
  await prisma.$disconnect();
}

test.after(async () => {
  if (!LIVE) return;
  await cleanup();
});

liveTest("Phase 14.4 live MySQL proves Dashboard aggregates, boundaries, security and cleanup safety", async () => {
  const preOverview = await getDashboardOverview(prisma, fixedNow);
  ids.roomType = (await prisma.roomType.create({ data: {
    name: `${prefix}_TYPE`, capacity: 2, basePrice: money("123.45"),
  } })).id;

  const admin = await createUser("ADMIN", {
    type: "STAFF", staff: { position: "MANAGER", isAdmin: true },
  });
  const manager = await createUser("MANAGER", {
    type: "STAFF", staff: { position: "MANAGER", isAdmin: false },
  });
  const reception = await createUser("RECEPTION", {
    type: "STAFF", staff: { position: "RECEPTION", isAdmin: false },
  });
  const housekeeping = await createUser("HOUSEKEEPING", {
    type: "STAFF", staff: { position: "HOUSEKEEPING", isAdmin: false },
  });
  const sentinel = await createUser("CUSTOMER_SENTINEL", {
    withCustomer: true, createdAt: new Date("2042-09-01T17:00:00.000Z"),
    passwordHash: `${prefix}_CREDENTIAL_SENTINEL`,
  });
  await prisma.passwordResetToken.create({ data: {
    userId: sentinel.id, token: `${prefix}_RESET_SENTINEL`,
    expiresAt: new Date("2042-10-01T00:00:00.000Z"),
  } });
  for (const [label, createdAt] of [
    ["CUSTOMER_BEFORE", "2042-08-31T16:59:59.999Z"],
    ["CUSTOMER_MONTH_START", "2042-08-31T17:00:00.000Z"],
    ["CUSTOMER_TODAY", "2042-09-02T02:00:00.000Z"],
    ["CUSTOMER_TOMORROW_BOUNDARY", "2042-09-02T17:00:00.000Z"],
    ["CUSTOMER_OUTSIDE", "2042-09-02T17:00:00.001Z"],
  ]) await createUser(label, { createdAt: new Date(createdAt) });
  tokens.admin = createAccessToken(admin);
  tokens.manager = createAccessToken(manager);
  tokens.reception = createAccessToken(reception);
  tokens.housekeeping = createAccessToken(housekeeping);
  tokens.user = createAccessToken(sentinel);

  const statusRoom = await createRoom("STATUS_MATRIX");
  const todayStatuses = [
    "PENDING", "CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "CANCELLED", "NO_SHOW",
  ];
  for (const status of todayStatuses)
    await createBooking(`TODAY_${status}`, statusRoom.id, { status });
  await createBooking("YESTERDAY_CONTROL", statusRoom.id, {
    checkIn: date("2042-09-01"), checkOut: date("2042-09-02"), status: "CONFIRMED",
  });
  await createBooking("TOMORROW_CONTROL", statusRoom.id, {
    checkIn: date("2042-09-03"), checkOut: date("2042-09-04"), status: "CONFIRMED",
  });

  const availabilityCases = [
    ["SPANS", "2042-09-01", "2042-09-03", "PENDING"],
    ["ENDS", "2042-09-01", "2042-09-02", "PENDING"],
    ["STARTS", "2042-09-02", "2042-09-03", "PENDING"],
    ["BEFORE", "2042-08-29", "2042-08-30", "PENDING"],
    ["AFTER", "2042-09-04", "2042-09-05", "PENDING"],
    ["CANCELLED", "2042-09-01", "2042-09-03", "CANCELLED"],
    ["CHECKED_OUT", "2042-09-01", "2042-09-03", "CHECKED_OUT"],
    ["NO_SHOW", "2042-09-01", "2042-09-03", "NO_SHOW"],
  ];
  for (const [label, checkIn, checkOut, status] of availabilityCases) {
    const room = await createRoom(`AVAIL_${label}`);
    await createBooking(`AVAIL_${label}`, room.id, { checkIn: date(checkIn), checkOut: date(checkOut), status });
  }
  await createRoom("INACTIVE", { isActive: false });
  await createRoom("OUT_OF_SERVICE", { status: "OUT_OF_SERVICE" });

  const occupiedRoom = await createRoom("OCCUPIED_DISTINCT");
  await createBooking("OCC_FIRST", occupiedRoom.id, {
    checkIn: date("2042-08-31"), checkOut: date("2042-09-01"), status: "PENDING",
  });
  await createBooking("OCC_LAST", occupiedRoom.id, {
    checkIn: date("2042-09-30"), checkOut: date("2042-10-01"), status: "CONFIRMED",
  });
  for (const status of ["CANCELLED", "CHECKED_OUT", "NO_SHOW"]) {
    const room = await createRoom(`OCC_${status}`);
    await createBooking(`OCC_${status}`, room.id, {
      checkIn: date("2042-09-01"), checkOut: date("2042-09-30"), status,
    });
  }
  const noOverlap = await createRoom("OCC_NO_OVERLAP");
  await createBooking("OCC_NO_OVERLAP", noOverlap.id, {
    checkIn: date("2042-10-01"), checkOut: date("2042-10-02"), status: "PENDING",
  });

  const range = dashboardDateContext(fixedNow);
  await createInvoice("WEEK_PREVIOUS_SUNDAY", new Date(range.weekDateTimeStart.getTime() - 1));
  await createInvoice("WEEK_MONDAY", range.weekDateTimeStart, { subtotal: "10000.50", discountAmount: "0.10" });
  await createInvoice("WEEK_MIDDLE", new Date("2042-09-02T05:00:00.000Z"), { subtotal: "12345.67", discountAmount: "45.67" });
  await createInvoice("WEEK_SUNDAY", new Date(range.weekDateTimeEnd.getTime() - 1), { subtotal: "0.20", discountAmount: "0.10" });
  await createInvoice("WEEK_NEXT_MONDAY", range.weekDateTimeEnd);
  await createInvoice("WEEK_NON_DONE", new Date("2042-09-02T06:00:00.000Z"), { status: "ACTIVE", subtotal: "99999.99", discountAmount: "0" });
  for (let offset = -6; offset <= 0; offset += 1) {
    const month = new Date(Date.UTC(2042, 8 + offset, 15, 5));
    if (offset !== -3) await createInvoice(`SERIES_${offset + 6}`, month, {
      subtotal: `${100 + offset + 6}.50`, discountAmount: "0.50",
    });
  }

  const overview = await getDashboardOverview(prisma, fixedNow);
  const fixtureSameDayBookings = await prisma.booking.count({ where: {
    bookingCode: { startsWith: prefix }, checkIn: range.today,
  } });
  const fixtureSameDayNoShows = await prisma.booking.count({ where: {
    bookingCode: { startsWith: prefix }, checkIn: range.today, status: "NO_SHOW",
  } });
  const fixtureTodayBookings = await prisma.booking.count({ where: {
    bookingCode: { startsWith: prefix }, checkIn: range.today,
    status: { not: "NO_SHOW" },
  } });
  assert.deepEqual(todayStatuses, [
    "PENDING", "CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "CANCELLED", "NO_SHOW",
  ]);
  assert.equal(fixtureSameDayNoShows, 1);
  assert.equal(fixtureTodayBookings, fixtureSameDayBookings - fixtureSameDayNoShows);
  assert.equal(overview.todayBookings - preOverview.todayBookings, fixtureTodayBookings);
  assert.equal(overview.totalRooms - preOverview.totalRooms, ids.rooms.length);
  const fixtureAvailable = await prisma.room.count({ where: {
    id: { in: ids.rooms }, isActive: true,
    bookings: { none: {
      checkIn: { lt: range.today }, checkOut: { gt: range.today },
      status: { notIn: ["CANCELLED", "CHECKED_OUT", "NO_SHOW"] },
    } },
  } });
  assert.equal(overview.availableRooms - preOverview.availableRooms, fixtureAvailable);
  assert.equal(overview.occupancyPct,
    Math.round(((overview.totalRooms - overview.availableRooms) / overview.totalRooms) * 100));
  assert.equal(overview.weekRevenue - preOverview.weekRevenue, 22300.5);
  assert.equal(overview.newCustomers - preOverview.newCustomers, 4);
  assert.equal(Number.isFinite(overview.occupancyPct), true);

  const occupancy = await getDashboardOccupancy(prisma, fixedNow);
  const occupied = await prisma.booking.findMany({ where: {
    checkIn: { lte: range.monthDateEnd }, checkOut: { gte: range.monthDateStart },
    status: { notIn: ["CANCELLED", "CHECKED_OUT", "NO_SHOW"] },
  }, distinct: ["roomId"], select: { roomId: true } });
  assert.equal(occupancy.occupancyPct,
    Math.round((occupied.length / await prisma.room.count()) * 100));
  assert.equal(occupancy.totalRevenueDeltaPct, 0);
  assert.equal(occupancy.occupancyDeltaPct, 0);
  assert.equal(Number.isFinite(occupancy.totalRevenue), true);

  const revenue = await getDashboardRevenue(prisma, fixedNow);
  assert.equal(revenue.months.length, 6);
  assert.deepEqual(revenue.months.map(({ month, label }) => [month, label]), [
    ["2042-04", "T4"], ["2042-05", "T5"], ["2042-06", "T6"],
    ["2042-07", "T7"], ["2042-08", "T8"], ["2042-09", "T9"],
  ]);
  assert.equal(revenue.months.find(({ month }) => month === "2042-06").revenue, 0);
  assert.equal(revenue.months.every(({ revenue: value }) => Number.isFinite(value)), true);

  const monthly = await getDashboardBookingStats(prisma, "2042-09", fixedNow);
  const monthRows = await prisma.booking.findMany({ where: {
    bookingCode: { startsWith: prefix }, checkIn: { gte: date("2042-09-01"), lt: date("2042-10-01") },
  }, select: { status: true } });
  assert.equal(monthly.total, monthRows.length);
  assert.equal(monthly.success, monthRows.filter(({ status }) =>
    ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"].includes(status)).length);
  assert.equal(monthly.cancelled, monthRows.filter(({ status }) => status === "CANCELLED").length);
  assert.equal(monthly.cancelRate, Math.round(monthly.cancelled * 100 / monthly.total));
  assert.deepEqual(await getDashboardBookingStats(prisma, "2099-12", fixedNow), {
    month: "2099-12", total: 0, success: 0, cancelled: 0, cancelRate: 0,
  });
  const emptyRevenue = await getDashboardRevenue(prisma, new Date("2099-12-15T00:00:00Z"));
  assert.equal(emptyRevenue.months.length, 6);
  assert.equal(emptyRevenue.months.every(({ revenue: value }) => value === 0), true);
  assert.deepEqual((await getDashboardRevenue(prisma, new Date("2043-01-15T00:00:00Z"))).months
    .map(({ month }) => month), ["2042-08", "2042-09", "2042-10", "2042-11", "2042-12", "2043-01"]);

  const actualToday = dashboardDateContext(new Date()).today;
  const relationRoom = await createRoom("RELATION_SECURITY");
  await createBooking("RELATION_SECURITY", relationRoom.id, {
    checkIn: actualToday, checkOut: actualToday, status: "CONFIRMED", customerId: sentinel.customer.id,
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  for (const path of ["checkins", "checkouts"]) {
    const result = await request(`/api/staff/stats/${path}`, tokens.admin);
    assert.equal(result.status, 200);
    const serialized = JSON.stringify(result.body);
    for (const secret of [`${prefix}_CREDENTIAL_SENTINEL`, `${prefix}_RESET_SENTINEL`, "passwordHash", "resetTokens"])
      assert.equal(serialized.includes(secret), false);
  }
  for (const [canonical, legacy] of [
    ["overview", "summary"], ["occupancy", "monthly-kpis"], ["revenue", "monthly-revenue"],
  ]) assert.deepEqual(
    (await request(`/api/staff/stats/${canonical}`, tokens.admin)).body.data,
    (await request(`/api/admin/dashboard/${legacy}`, tokens.admin)).body.data,
  );
  assert.deepEqual(
    (await request("/api/staff/stats/bookings?month=2042-09", tokens.admin)).body.data,
    (await request("/api/admin/dashboard/monthly-booking-stats?month=2042-09", tokens.admin)).body.data,
  );
  for (const invalid of ["2042-1", "2042-00", "2042-13", "2042%2F09", "2042-09-01", "abc", ""])
    assert.equal((await request(`/api/staff/stats/bookings?month=${invalid}`, tokens.admin)).status, 400);
  for (const token of [tokens.admin, tokens.manager, tokens.reception])
    assert.equal((await request("/api/staff/stats/overview", token)).status, 200);
  for (const token of [tokens.admin, tokens.manager])
    assert.equal((await request("/api/staff/stats/occupancy", token)).status, 200);
  for (const token of [tokens.reception, tokens.housekeeping, tokens.user])
    assert.equal((await request("/api/staff/stats/occupancy", token)).status, 403);
  assert.equal((await request("/api/staff/stats/overview", tokens.housekeeping)).status, 403);
  assert.equal((await request("/api/staff/stats/overview", tokens.user)).status, 403);
  assert.equal((await request("/api/staff/stats/overview")).status, 401);
  const reviewCanonical = await request("/api/staff/stats/reviews", tokens.admin);
  const reviewOriginal = await request("/api/staff/reviews/stats", tokens.admin);
  assert.equal(reviewCanonical.status, 200);
  assert.deepEqual(reviewCanonical.body.data, reviewOriginal.body.data);
  for (const path of ["overview", "occupancy", "revenue", "bookings?month=2042-09", "reviews"])
    assert.equal(JSON.stringify((await request(`/api/staff/stats/${path}`, tokens.admin)).body).includes(prefix), false);

  let release;
  let bookingRead;
  const released = new Promise((resolve) => { release = resolve; });
  const observed = new Promise((resolve) => { bookingRead = resolve; });
  const observingClient = {
    booking: { count: async (args) => { const result = await prisma.booking.count(args); bookingRead(); return result; } },
    room: { count: async (args) => { if (!args) await released; return prisma.room.count(args); } },
    invoice: { findMany: (args) => prisma.invoice.findMany(args) },
    user: { count: (args) => prisma.user.count(args) },
  };
  const observation = getDashboardOverview(observingClient, fixedNow);
  await observed;
  await createRoom("SNAPSHOT_CONCURRENT_WRITE");
  release();
  const mixed = await observation;
  assert.equal(Object.values(mixed).every((value) => typeof value === "number" && Number.isFinite(value)), true);
});
