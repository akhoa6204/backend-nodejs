import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelGuestRequestForCustomer,
  createGuestRequestByStaff,
  createGuestRequestForCustomer,
  parseGuestRequestCreate,
  updateGuestRequest,
} from "../src/services/guest-request.service.js";

const now = new Date("2026-12-20T03:00:00.000Z");
const row = (overrides = {}) => ({
  id: 12, bookingId: 5, roomId: 3, type: "AMENITY", content: "Thêm khăn", status: "OPEN", source: "GUEST", note: null,
  createdById: 9, handledById: null, resolvedAt: null, createdAt: now, updatedAt: now,
  booking: { id: 5, bookingCode: "BK5", fullName: "An", phone: "0900000000" }, room: { id: 3, name: "301" }, handledBy: null,
  ...overrides,
});

function client({ booking = { id: 5, roomId: 3, status: "CHECKED_IN" }, existing = row() } = {}) {
  const calls = [];
  return {
    calls,
    booking: { findFirst: async (args) => { calls.push(["booking", args]); return booking; } },
    guestRequest: {
      create: async (args) => { calls.push(["create", args]); return row({ ...args.data }); },
      findFirst: async () => existing,
      findUnique: async () => existing,
      update: async (args) => { calls.push(["update", args]); return row({ ...existing, ...args.data }); },
    },
  };
}

test("request body needs a known type and short content", () => {
  assert.deepEqual(parseGuestRequestCreate({ type: "FOOD", content: "  Cháo  " }), { type: "FOOD", content: "Cháo" });
  assert.throws(() => parseGuestRequestCreate({ type: "SPA", content: "x" }), { code: "INVALID_GUEST_REQUEST" });
  assert.throws(() => parseGuestRequestCreate({ type: "FOOD", content: " " }), { code: "INVALID_GUEST_REQUEST" });
  assert.throws(() => parseGuestRequestCreate({ type: "FOOD", content: "x".repeat(501) }), { code: "INVALID_GUEST_REQUEST" });
});

test("a guest can only send requests on their own booking while staying", async () => {
  const c = client();
  const created = await createGuestRequestForCustomer(9, 5, { type: "AMENITY", content: "Thêm khăn" }, { client: c });
  assert.equal(created.code, "YC-0012");
  assert.deepEqual(c.calls[0][1].where, { id: 5, customer: { is: { userId: 9 } } });
  assert.equal(c.calls[1][1].data.roomId, 3);
  assert.equal(c.calls[1][1].data.source, "GUEST");
  await assert.rejects(createGuestRequestForCustomer(9, 5, { type: "AMENITY", content: "x" }, { client: client({ booking: { id: 5, roomId: 3, status: "CONFIRMED" } }) }), { code: "BOOKING_NOT_IN_STAY", status: 409 });
  await assert.rejects(createGuestRequestForCustomer(9, 5, { type: "AMENITY", content: "x" }, { client: client({ booking: null }) }), { code: "BOOKING_NOT_FOUND", status: 404 });
});

test("staff log requests for a staying booking", async () => {
  const c = client();
  const created = await createGuestRequestByStaff({ bookingId: 5, type: "HOUSEKEEPING", content: "Dọn phòng" }, { userId: 2, client: c });
  assert.equal(created.source, "STAFF");
});

test("guests can withdraw only OPEN requests", async () => {
  const cancelled = await cancelGuestRequestForCustomer(9, 5, 12, { client: client() });
  assert.equal(cancelled.status, "CANCELLED");
  await assert.rejects(cancelGuestRequestForCustomer(9, 5, 12, { client: client({ existing: row({ status: "IN_PROGRESS" }) }) }), { code: "GUEST_REQUEST_LOCKED" });
});

test("status moves forward only and records who handled it", async () => {
  const c = client();
  const started = await updateGuestRequest(12, { status: "IN_PROGRESS" }, { userId: 2, client: c, now });
  assert.equal(started.status, "IN_PROGRESS");
  assert.equal(c.calls[0][1].data.handledById, 2);
  assert.equal(c.calls[0][1].data.resolvedAt, null);
  const done = client({ existing: row({ status: "IN_PROGRESS" }) });
  await updateGuestRequest(12, { status: "DONE", note: "Đã mang lên" }, { userId: 2, client: done, now });
  assert.equal(done.calls[0][1].data.resolvedAt, now);
  assert.equal(done.calls[0][1].data.note, "Đã mang lên");
  await assert.rejects(updateGuestRequest(12, { status: "OPEN" }, { client: client({ existing: row({ status: "DONE" }) }) }), { code: "INVALID_GUEST_REQUEST_STATUS", status: 409 });
  await assert.rejects(updateGuestRequest(12, {}, { client: client() }), { code: "INVALID_GUEST_REQUEST" });
});
