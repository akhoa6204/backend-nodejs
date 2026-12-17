import assert from "node:assert/strict";
import test from "node:test";
import { assertRoomCapacity, mapBookingCreateRequest, parseGuestCounts } from "../src/services/booking/create.service.js";

const body = (extra = {}) => ({
  roomId: 4, checkInDate: "2026-09-10", checkOutDate: "2026-09-12", guestName: "Guest", guestPhone: "0900000000", ...extra,
});

test("guest counts default to one adult and validate ranges", () => {
  assert.deepEqual(parseGuestCounts({}), { adults: 1, children: 0, childAges: null, extraBeds: 0 });
  assert.deepEqual(parseGuestCounts({ adults: 2, children: 1, childAges: [4], extraBeds: 1 }), { adults: 2, children: 1, childAges: [4], extraBeds: 1 });
  assert.throws(() => parseGuestCounts({ adults: 0 }), (error) => error.code === "INVALID_GUEST_COUNT");
  assert.throws(() => parseGuestCounts({ children: 2, childAges: [3] }), (error) => error.code === "INVALID_CHILD_AGES");
  assert.throws(() => parseGuestCounts({ extraBeds: 3 }), (error) => error.code === "INVALID_GUEST_COUNT");
});

test("small children do not count toward capacity; extra beds add room", () => {
  assert.doesNotThrow(() => assertRoomCapacity({ adults: 2, children: 1, childAges: [3], extraBeds: 0 }, 2, 6));
  assert.throws(() => assertRoomCapacity({ adults: 2, children: 1, childAges: [8], extraBeds: 0 }, 2, 6), (error) => error.code === "ROOM_CAPACITY_EXCEEDED");
  assert.doesNotThrow(() => assertRoomCapacity({ adults: 2, children: 1, childAges: [8], extraBeds: 1 }, 2, 6));
  assert.throws(() => assertRoomCapacity({ adults: 3, children: 0, childAges: null, extraBeds: 0 }, 2, 6));
});

test("walk-in and source are validated", () => {
  const mapped = mapBookingCreateRequest(body({ walkIn: true, paymentMethod: "CARD", source: "WALK_IN" }));
  assert.deepEqual([mapped.walkIn, mapped.walkInPaymentMethod, mapped.source], [true, "CARD", "WALK_IN"]);
  assert.throws(() => mapBookingCreateRequest(body({ walkIn: true, paymentMethod: "MOMO" })), (error) => error.code === "INVALID_PAYMENT_METHOD");
  assert.throws(() => mapBookingCreateRequest(body({ source: "OTA" })), (error) => error.code === "INVALID_SOURCE");
});
