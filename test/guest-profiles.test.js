import assert from "node:assert/strict";
import test from "node:test";
import { permissionsForRole } from "../src/constants/permissions.js";
import { guestRouter } from "../src/routes/guest.routes.js";
import {
  createGuest,
  exportGuestsCsv,
  getGuest,
  getGuestSummary,
  guestStats,
  listGuests,
  lookupGuest,
  syncGuestProfiles,
  updateGuest,
} from "../src/services/guest.service.js";
import { parseGuestCreate, phoneKeyOf } from "../src/validators/guest.validator.js";

const NOW = new Date("2026-12-14T06:00:00.000Z");
const day = (iso) => new Date(`${iso}T00:00:00.000Z`);
let nextBookingId = 1;
const booking = (overrides) => ({
  id: nextBookingId++,
  bookingCode: `DS${nextBookingId}`,
  fullName: "Lê Văn Hùng",
  phone: "0905 123 456",
  email: "hung.le@gmail.com",
  status: "CHECKED_OUT",
  checkIn: day("2026-09-02"),
  checkOut: day("2026-09-05"),
  createdAt: day("2026-08-20"),
  staffId: null,
  room: { id: 4, name: "304", roomType: { id: 2, name: "Deluxe" } },
  invoice: { subtotal: 5_120_000, discountAmount: 0, tax: 0 },
  review: null,
  ...overrides,
});

function fakeClient({ bookings = [], profiles = [] } = {}) {
  const state = { profiles: profiles.map((p) => ({ tags: [], createdAt: NOW, updatedAt: NOW, ...p })) };
  let nextId = Math.max(0, ...state.profiles.map((p) => p.id)) + 1;
  const matches = (profile, where = {}) => {
    if (where.id?.not && profile.id === where.id.not) return false;
    if (where.OR) return where.OR.some((cond) => Object.entries(cond).every(([key, value]) => profile[key] === value));
    if (where.id) return profile.id === where.id;
    return true;
  };
  return {
    state,
    booking: { findMany: async () => bookings },
    guestProfile: {
      findMany: async () => [...state.profiles].sort((a, b) => b.id - a.id),
      findUnique: async ({ where }) => state.profiles.find((p) => p.id === where.id) ?? null,
      findFirst: async ({ where }) => state.profiles.find((p) => matches(p, where)) ?? null,
      createMany: async ({ data }) => {
        for (const row of data) state.profiles.push({ id: nextId++, updatedAt: NOW, createdAt: NOW, ...row });
        return { count: data.length };
      },
      create: async ({ data }) => {
        const row = { id: nextId++, createdAt: NOW, updatedAt: NOW, ...data };
        state.profiles.push(row);
        return row;
      },
      update: async ({ where, data }) => Object.assign(state.profiles.find((p) => p.id === where.id), data),
    },
  };
}

const rejectsCode = (promise, code, status) => assert.rejects(promise, (error) => {
  assert.equal(error.code, code);
  if (status) assert.equal(error.status, status);
  return true;
});

test("phone keys ignore spacing and fold +84 into 0", () => {
  assert.equal(phoneKeyOf("0905 123 456"), "0905123456");
  assert.equal(phoneKeyOf("+84 905 123 456"), "0905123456");
  assert.equal(phoneKeyOf("12"), null);
});

test("sync creates one profile per phone with the first booking's date and newest name", async () => {
  const client = fakeClient({
    bookings: [
      booking({ fullName: "Hung Le", createdAt: day("2025-03-01") }),
      booking({ phone: "+84905123456", fullName: "Lê Văn Hùng", createdAt: day("2026-12-01") }),
      booking({ phone: "0912 000 111", email: null, fullName: "Trần Mai", createdAt: day("2026-12-05") }),
    ],
  });
  assert.equal(await syncGuestProfiles(client), 2);
  const hung = client.state.profiles.find((p) => p.phoneKey === "0905123456");
  assert.equal(hung.fullName, "Lê Văn Hùng");
  assert.deepEqual(hung.createdAt, day("2025-03-01"));
  assert.equal(await syncGuestProfiles(client), 0);
});

test("sync skips bookings whose email already has a profile", async () => {
  const client = fakeClient({
    profiles: [{ id: 1, fullName: "Hùng", phone: null, phoneKey: null, email: "hung.le@gmail.com" }],
    bookings: [booking({})],
  });
  assert.equal(await syncGuestProfiles(client), 0);
});

test("stats count stays, nights, spend, in-house and arriving", () => {
  const stats = guestStats([
    booking({ status: "CHECKED_IN", checkIn: day("2026-12-12"), checkOut: day("2026-12-15"), room: { id: 1, name: "102" }, invoice: { subtotal: 4_318_040, discountAmount: 0, tax: 0 } }),
    booking({ status: "CHECKED_OUT", invoice: { subtotal: 5_200_000, discountAmount: 80_000, tax: 0 }, review: { overall: 5, isActive: true } }),
    booking({ status: "CANCELLED", checkIn: day("2026-10-01"), checkOut: day("2026-10-03") }),
    booking({ status: "CONFIRMED", checkIn: day("2027-01-10"), checkOut: day("2027-01-12"), invoice: { subtotal: 9_000_000, discountAmount: 0, tax: 0 } }),
  ], NOW);
  assert.equal(stats.stays, 3);
  assert.equal(stats.nights, 6);
  assert.equal(stats.totalSpend, 4_318_040 + 5_120_000);
  assert.equal(stats.inHouse, true);
  assert.equal(stats.returning, true);
  assert.equal(stats.averageRating, 5);
  assert.deepEqual(stats.latest, { type: "IN_HOUSE", date: day("2026-12-12"), room: "102" });
});

test("list filters by segment and search, in-house guests first", async () => {
  const client = fakeClient({
    profiles: [
      { id: 1, fullName: "Lê Văn Hùng", phone: "0905 123 456", phoneKey: "0905123456", email: "hung.le@gmail.com", tags: ["VIP"] },
      { id: 2, fullName: "Phạm Minh Tuấn", phone: "0905 112 233", phoneKey: "0905112233", email: null },
    ],
    bookings: [
      booking({}),
      booking({ phone: "0905112233", email: null, status: "CHECKED_IN", checkIn: day("2026-12-13"), checkOut: day("2026-12-16") }),
    ],
  });
  const all = await listGuests({}, { client, now: NOW });
  assert.deepEqual(all.items.map((g) => g.id), [2, 1]);
  assert.equal(all.pagination.total, 2);
  assert.deepEqual((await listGuests({ segment: "VIP" }, { client, now: NOW })).items.map((g) => g.id), [1]);
  assert.deepEqual((await listGuests({ segment: "IN_HOUSE" }, { client, now: NOW })).items.map((g) => g.id), [2]);
  assert.deepEqual((await listGuests({ q: "112 233" }, { client, now: NOW })).items.map((g) => g.id), [2]);
  await rejectsCode(listGuests({ segment: "NOPE" }, { client, now: NOW }), "INVALID_GUEST", 400);
});

test("summary reports totals, returning rate and new guests this month", async () => {
  const client = fakeClient({
    bookings: [
      booking({ createdAt: day("2025-01-01") }),
      booking({ checkIn: day("2026-11-01"), checkOut: day("2026-11-02"), createdAt: day("2026-10-20") }),
      booking({ phone: "0912000111", email: null, createdAt: day("2026-12-03"), status: "CONFIRMED", checkIn: day("2026-12-20"), checkOut: day("2026-12-21") }),
    ],
  });
  const summary = await getGuestSummary({ client, now: NOW });
  assert.equal(summary.total, 2);
  assert.equal(summary.returningRate, 50);
  assert.equal(summary.newThisMonth, 1);
  assert.equal(summary.segments.RETURNING, 1);
});

test("create refuses a phone that already has a profile and returns the existing guest", async () => {
  const client = fakeClient({
    profiles: [{ id: 7, fullName: "Lê Văn Hùng", phone: "0905 123 456", phoneKey: "0905123456", email: null }],
    bookings: [booking({}), booking({})],
  });
  await assert.rejects(createGuest({ fullName: "Hùng", phone: "+84 905 123 456" }, { client, now: NOW }), (error) => {
    assert.equal(error.status, 409);
    assert.deepEqual(error.details.existing, { id: 7, fullName: "Lê Văn Hùng", phone: "0905 123 456", email: null, stays: 2 });
    return true;
  });
  assert.equal((await lookupGuest({ phone: "0905123456" }, { client, now: NOW })).match.id, 7);
  assert.equal((await lookupGuest({ phone: "0905123456", excludeId: "7" }, { client, now: NOW })).match, null);
});

test("create stores the phone key and returns the detail view", async () => {
  const client = fakeClient();
  const guest = await createGuest({ fullName: "John Smith", phone: "+44 7700 900123", email: "J.Smith@mail.co.uk", nationality: "UK", tags: ["VIP"] }, { client, now: NOW });
  assert.equal(guest.email, "j.smith@mail.co.uk");
  assert.equal(client.state.profiles[0].phoneKey, "447700900123");
  assert.deepEqual(guest.bookings, []);
  assert.equal(guest.stats.stays, 0);
});

test("validation needs a name and a phone or email, and only known tags", () => {
  assert.throws(() => parseGuestCreate({ fullName: "A" }), /phone or email/);
  assert.throws(() => parseGuestCreate({ phone: "0905123456" }), /fullName/);
  assert.throws(() => parseGuestCreate({ fullName: "A", phone: "0905123456", tags: ["GOLD"] }), /tags/);
  assert.throws(() => parseGuestCreate({ fullName: "A", phone: "0905123456", dob: "1988-02-30" }), /dob/);
  assert.throws(() => parseGuestCreate({ fullName: "A", phone: "0905123456", extra: 1 }), /Unknown field/);
});

test("detail lists bookings, reviews and preferred source", async () => {
  const client = fakeClient({
    profiles: [{ id: 3, fullName: "Lê Văn Hùng", phone: "0905 123 456", phoneKey: "0905123456", email: "hung.le@gmail.com" }],
    bookings: [
      booking({ review: { overall: 4, comment: "Ổn", createdAt: day("2026-09-06"), isActive: true } }),
      booking({ checkIn: day("2026-04-28"), checkOut: day("2026-04-30"), staffId: 2 }),
      booking({ phone: "0999999999", email: "other@x.vn" }),
    ],
  });
  const guest = await getGuest("3", { client, now: NOW });
  assert.equal(guest.bookings.length, 2);
  assert.equal(guest.bookings[0].checkInDate, "2026-09-02");
  assert.equal(guest.reviews[0].overall, 4);
  assert.equal(guest.preferredSource, "WEBSITE");
  await rejectsCode(getGuest("99", { client, now: NOW }), "GUEST_NOT_FOUND", 404);
});

test("update refuses an email used by another guest", async () => {
  const client = fakeClient({
    profiles: [
      { id: 1, fullName: "A", phone: "0905000001", phoneKey: "0905000001", email: "a@x.vn" },
      { id: 2, fullName: "B", phone: "0905000002", phoneKey: "0905000002", email: "b@x.vn" },
    ],
  });
  await rejectsCode(updateGuest("2", { email: "a@x.vn" }, { client, now: NOW }), "GUEST_EXISTS", 409);
  const updated = await updateGuest("2", { tags: ["CORPORATE"], note: "Công ty ABC" }, { client, now: NOW });
  assert.deepEqual(updated.tags, ["CORPORATE"]);
  await rejectsCode(updateGuest("2", { phone: null, email: null }, { client, now: NOW }), "INVALID_GUEST", 400);
});

test("export is a CSV with a BOM and quoted cells", async () => {
  const client = fakeClient({
    profiles: [{ id: 1, fullName: "Công ty TNHH ABC, Đà Nẵng", phone: "028 3822 1100", phoneKey: "02838221100", email: null, tags: ["CORPORATE"] }],
  });
  const csv = await exportGuestsCsv({}, { client, now: NOW });
  assert.ok(csv.startsWith("﻿Ho ten,"));
  assert.match(csv, /"Công ty TNHH ABC, Đà Nẵng",028 3822 1100,,,CORPORATE,0,0,0/);
});

test("routes and permissions: reception reads and edits guests, housekeeping cannot", () => {
  const routes = guestRouter.stack.map((layer) => `${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path}`);
  assert.deepEqual(routes, ["GET /", "GET /summary", "GET /lookup", "GET /export", "GET /by-booking/:bookingId", "GET /:id", "POST /", "PATCH /:id"]);
  const reception = permissionsForRole("RECEPTIONIST");
  for (const permission of ["GUEST_READ", "GUEST_CREATE", "GUEST_UPDATE"]) assert.ok(reception.includes(permission));
  assert.ok(!reception.includes("GUEST_DELETE"));
  assert.ok(!permissionsForRole("HOUSEKEEPING").includes("GUEST_READ"));
});
