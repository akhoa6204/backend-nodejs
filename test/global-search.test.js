import test from "node:test";
import assert from "node:assert/strict";
import { getBookingGuestProfile, globalSearch, parseSearchQuery } from "../src/services/search.service.js";

function client() {
  const calls = {};
  const record = (name, rows) => async (args) => { calls[name] = args; return rows; };
  return {
    calls,
    booking: {
      findMany: record("booking", [{ id: 1, bookingCode: "DS-1", fullName: "Lê Hùng", phone: "0905 123 456", email: "h@x.test", status: "CONFIRMED", checkIn: new Date(), checkOut: new Date(), room: { id: 3, name: "301", roomType: { name: "Deluxe" } } }]),
      findUnique: async () => ({ id: 1, phone: "+84 905 123 456", email: null }),
    },
    guestProfile: {
      findMany: async (args) => {
        calls.guestProfile = [...(calls.guestProfile ?? []), args];
        return [{ id: 7, fullName: "Lê Hùng", phone: "0905123456", phoneKey: "0905123456", email: "h@x.test", tags: ["VIP"], note: "Thích phòng tầng cao" }];
      },
    },
    room: { findMany: record("room", [{ id: 3, name: "301", floor: 3, status: "VACANT_CLEAN", roomType: { name: "Deluxe" } }]) },
    invoice: { findMany: record("invoice", [{ id: 9, invoiceCode: "HD-9", status: "PAID", bookingId: 1, booking: { bookingCode: "DS-1", fullName: "Lê Hùng" } }]) },
  };
}

test("query must be 2 to 100 characters", () => {
  assert.throws(() => parseSearchQuery({ q: " a " }), /ít nhất 2/);
  assert.deepEqual(parseSearchQuery({ q: " 0905 " }), { q: "0905" });
});

test("admin search fills every section and marks VIP bookings", async () => {
  const db = client();
  const result = await globalSearch({ q: "0905" }, { role: "ADMIN", client: db });
  assert.equal(result.bookings[0].guest.vip, true);
  assert.equal(result.bookings[0].guest.note, "Thích phòng tầng cao");
  assert.equal(result.guests[0].vip, true);
  assert.equal(result.rooms[0].floor, 3);
  assert.equal(result.invoices[0].bookingCode, "DS-1");
  assert.ok(db.calls.booking.where.OR.some((c) => c.phone?.contains === "0905"));
});

test("sections follow the role's permissions", async () => {
  const db = client();
  const result = await globalSearch({ q: "301" }, { role: "HOUSEKEEPING", client: db });
  assert.equal(result.invoices.length, 0);
  assert.equal(db.calls.invoice, undefined);
});

test("booking guest profile matches by phone key", async () => {
  const profile = await getBookingGuestProfile("1", { client: client() });
  assert.deepEqual(profile, { id: 7, tags: ["VIP"], vip: true, blacklisted: false, note: "Thích phòng tầng cao" });
});
