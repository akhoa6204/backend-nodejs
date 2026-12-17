import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../src/config/prisma.js";
import {
  createCustomerBooking,
  createStaffBooking,
} from "../src/controllers/booking.controller.js";
import {
  assertNoBookingOverlap,
  createAtomicBooking,
  generateBookingCode,
  mapBookingCreateRequest,
  reservePromotionQuota,
} from "../src/services/booking/create.service.js";
import { BLOCKING_BOOKING_STATUSES } from "../src/constants/booking.constants.js";
import { presentCreatedBooking } from "../src/presenters/booking.presenter.js";
import { BookingDomainError } from "../src/validators/booking.validator.js";

const customerController = { create: createCustomerBooking };
const staffController = { create: createStaffBooking };

const baseBody = (overrides = {}) => ({
  roomId: 4,
  checkInDate: "2026-09-10",
  checkOutDate: "2026-09-12",
  estimatedArrivalTime: "14:30",
  bookingForSomeoneElse: false,
  guestName: "Guest Name",
  guestPhone: "0900000000",
  guestEmail: "guest@example.com",
  promotionCode: null,
  locale: "VI",
  ...overrides,
});

const user = (id, overrides = {}) => ({
  id,
  fullName: `User ${id}`,
  email: `user${id}@example.com`,
  phone: "0900000000",
  isActive: true,
  ...overrides,
});

const room = (overrides = {}) => ({
  id: 4,
  name: "401",
  roomTypeId: 2,
  status: "VACANT_CLEAN",
  isActive: true,
  roomType: {
    id: 2,
    name: "Deluxe",
    description: "Deluxe room",
    capacity: 2,
    basePrice: new Prisma.Decimal("100.10"),
    isActive: true,
    amenities: [],
    images: [],
  },
  ...overrides,
});

function promotion(overrides = {}) {
  return {
    id: 7,
    name: "Manual",
    description: "Discount",
    code: "SAVE10",
    discountType: "PERCENTAGE",
    discountValue: new Prisma.Decimal(10),
    startDate: new Date("2026-01-01T00:00:00.000Z"),
    endDate: new Date("2026-12-31T00:00:00.000Z"),
    active: true,
    autoApplied: false,
    priority: 10,
    stackable: true,
    quotaUsed: 0,
    quotaTotal: 10,
    minTotal: null,
    maxDiscountAmount: null,
    scope: "ROOM",
    ...overrides,
  };
}

function harness({
  selectedRoom = room(),
  overlap = null,
  customer = null,
  staff = null,
  promotions = [],
  quotaCount = 1,
  bookingError = null,
} = {}) {
  const calls = [];
  let promotionRead = 0;
  const tx = {
    $queryRaw: async (query) => {
      calls.push(["room-lock", query]);
      return selectedRoom ? [{ id: selectedRoom.id }] : [];
    },
    $executeRaw: async (query) => {
      calls.push(["quota", query]);
      return quotaCount;
    },
    room: {
      findUnique: async (args) => {
        calls.push(["room-read", args]);
        return selectedRoom;
      },
    },
    booking: {
      findFirst: async (args) => {
        calls.push(["overlap", args]);
        return overlap;
      },
      create: async (args) => {
        calls.push(["booking", args]);
        if (bookingError) throw bookingError;
        return {
          id: 21,
          createdAt: new Date("2026-09-02T00:00:00.000Z"),
          updatedAt: new Date("2026-09-02T00:00:00.000Z"),
          ...args.data,
        };
      },
    },
    customer: {
      findUnique: async (args) => {
        calls.push(["customer", args]);
        return customer;
      },
    },
    staff: {
      findUnique: async (args) => {
        calls.push(["staff", args]);
        return staff;
      },
    },
    promotion: {
      findMany: async (args) => {
        calls.push(["promotion-read", args]);
        const result = promotions[promotionRead] ?? [];
        promotionRead += 1;
        return result;
      },
    },
    invoice: {
      create: async (args) => {
        calls.push(["invoice", args]);
        return { id: 31, ...args.data };
      },
    },
    invoiceItem: {
      create: async (args) => {
        calls.push(["invoice-item", args]);
        return { id: 41, ...args.data };
      },
    },
    invoicePromotion: {
      createMany: async (args) => {
        calls.push(["snapshots", args]);
        return { count: args.data.length };
      },
    },
    // Zero rates keep these money assertions about pricing only; taxes are covered in invoice-runtime.
    setting: { findUnique: async ({ where }) => (where.key === "taxFee" ? { value: { vatPercent: 0, serviceChargePercent: 0 } } : null) },
  };
  const client = {
    transactionCount: 0,
    async $transaction(callback) {
      this.transactionCount += 1;
      calls.push(["transaction"]);
      return callback(tx);
    },
  };
  return { client, tx, calls };
}

const createOptions = (overrides = {}) => ({
  body: baseBody(),
  actor: null,
  audience: "CUSTOMER",
  now: new Date("2026-09-02T00:00:00.000Z"),
  bookingCode: "BOOK_TEST",
  invoiceCode: "INV_TEST",
  ...overrides,
});

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

test("canonical Java request fields map to existing Prisma fields", () => {
  const mapped = mapBookingCreateRequest(baseBody({ bookingForSomeoneElse: true, locale: "EN" }));
  assert.equal(mapped.roomId, 4);
  assert.equal(mapped.nights, 2);
  assert.equal(mapped.estimatedArrivalTime, "14:30:00");
  assert.equal(mapped.bookingForSomeoneElse, true);
  assert.equal(mapped.guestName, "Guest Name");
  assert.equal(mapped.promotionCode, null);
  assert.equal(mapped.locale, "EN");
});

test("legacy-only Node names are not canonical", () => {
  assert.throws(() => mapBookingCreateRequest({
    roomId: 4,
    checkIn: "2026-09-10",
    checkOut: "2026-09-12",
    fullName: "Guest",
    phone: "0900000000",
  }), { code: "REQUIRED_FIELD" });
});

test("date validation accepts one/multiple nights and rejects equal, reversed, invalid dates", () => {
  assert.equal(mapBookingCreateRequest(baseBody({ checkOutDate: "2026-09-11" })).nights, 1);
  assert.equal(mapBookingCreateRequest(baseBody()).nights, 2);
  for (const dates of [
    { checkOutDate: "2026-09-10" },
    { checkInDate: "2026-09-13" },
    { checkInDate: "2026-02-30" },
  ]) {
    assert.throws(() => mapBookingCreateRequest(baseBody(dates)), (error) =>
      ["INVALID_BOOKING_DATE", "INVALID_STAY_DATE"].includes(error.code));
  }
});

test("guest, phone, email, arrival time and locale follow Java validation", () => {
  assert.equal(mapBookingCreateRequest(baseBody({ bookingForSomeoneElse: true })).guestType, undefined);
  for (const patch of [
    { guestName: "" },
    { guestPhone: "123" },
    { guestEmail: "invalid" },
    { estimatedArrivalTime: "25:00" },
    { locale: "FR" },
  ]) assert.throws(() => mapBookingCreateRequest(baseBody(patch)), BookingDomainError);
});

test("booking codes preserve Java prefix and add entropy", () => {
  assert.equal(
    generateBookingCode({ now: 1725200000000, entropy: "a1-b2-c3" }),
    "BOOK_1725200000000_A1B2C3",
  );
  assert.match(generateBookingCode(), /^BOOK_\d+_[A-F0-9]{12}$/);
  assert.notEqual(generateBookingCode(), generateBookingCode());
});

test("Room lock is parameterized, first, and overlap is authoritative under the transaction", async () => {
  const h = harness();
  await createAtomicBooking(h.client, createOptions());
  assert.deepEqual(h.calls.slice(0, 4).map(([name]) => name), [
    "transaction", "room-lock", "room-read", "overlap",
  ]);
  const query = h.calls[1][1];
  assert.match(query.sql, /SELECT id FROM `Room` WHERE id = \? FOR UPDATE/);
  assert.deepEqual(query.values, [4]);
  const where = h.calls[3][1].where;
  assert.deepEqual(where.status.in, [...BLOCKING_BOOKING_STATUSES]);
  assert.equal(where.checkIn.lt.toISOString(), "2026-09-12T00:00:00.000Z");
  assert.equal(where.checkOut.gt.toISOString(), "2026-09-10T00:00:00.000Z");
});

test("PENDING, CONFIRMED, OVERDUE and CHECKED_IN block while terminal statuses are excluded", async () => {
  const query = {};
  await assertNoBookingOverlap({ booking: { findFirst: async (args) => {
    Object.assign(query, args.where);
    return null;
  } } }, {
    roomId: 4,
    checkIn: new Date("2026-09-12T00:00:00.000Z"),
    checkOut: new Date("2026-09-14T00:00:00.000Z"),
  });
  assert.deepEqual(query.status.in, ["PENDING", "CONFIRMED", "OVERDUE", "CHECKED_IN"]);
  for (const nonBlocking of ["CANCELLED", "CHECKED_OUT", "NO_SHOW"])
    assert.equal(query.status.in.includes(nonBlocking), false);
  assert.equal(query.checkOut.gt.toISOString(), "2026-09-12T00:00:00.000Z");
});

test("an overlap aborts before identity, promotion, or writes", async () => {
  const h = harness({ overlap: { id: 99 } });
  await assert.rejects(() => createAtomicBooking(h.client, createOptions()), {
    code: "BOOKING_ALREADY_EXISTS",
  });
  assert.deepEqual(h.calls.map(([name]) => name), [
    "transaction", "room-lock", "room-read", "overlap",
  ]);
});

test("missing, inactive, inactive-type and non-clean Rooms fail under lock", async () => {
  const cases = [
    [null, "ROOM_NOT_FOUND"],
    [room({ isActive: false }), "ROOM_INACTIVE"],
    [room({ roomType: { ...room().roomType, isActive: false } }), "ROOM_TYPE_INACTIVE"],
    [room({ status: "VACANT_DIRTY" }), "ROOM_NOT_VACANT_CLEAN"],
  ];
  for (const [selectedRoom, code] of cases) {
    const h = harness({ selectedRoom });
    await assert.rejects(() => createAtomicBooking(h.client, createOptions()), { code });
  }
});

test("authenticated customer identity is trusted and cannot be spoofed", async () => {
  const customer = { id: 51, userId: 5, user: user(5) };
  const h = harness({ customer });
  const result = await createAtomicBooking(h.client, createOptions({
    body: baseBody({ customerId: 5 }),
    actor: { id: 5, roleName: "USER" },
  }));
  assert.equal(h.calls.find(([name]) => name === "customer")[1].where.userId, 5);
  assert.equal(h.calls.find(([name]) => name === "booking")[1].data.customerId, 51);
  assert.equal(result.customer.id, 5);

  await assert.rejects(() => createAtomicBooking(harness({ customer }).client, createOptions({
    body: baseBody({ customerId: 6 }),
    actor: { id: 5, roleName: "USER" },
  })), { code: "CUSTOMER_ID_FORBIDDEN" });
});

test("anonymous callers cannot attach identities, but anonymous guest creation remains supported", async () => {
  const h = harness();
  const result = await createAtomicBooking(h.client, createOptions());
  assert.equal(result.customer, undefined);
  assert.equal(result.staff, undefined);
  await assert.rejects(() => createAtomicBooking(harness().client, createOptions({
    body: baseBody({ customerId: 5 }),
  })), { code: "CUSTOMER_ID_FORBIDDEN" });
});

test("staff attribution uses authenticated User and selected customerId is a User id", async () => {
  const selectedCustomer = { id: 61, userId: 6, user: user(6) };
  const authenticatedStaff = {
    id: 71,
    userId: 7,
    position: "RECEPTION",
    isAdmin: false,
    user: user(7),
  };
  const h = harness({ customer: selectedCustomer, staff: authenticatedStaff });
  const result = await createAtomicBooking(h.client, createOptions({
    audience: "STAFF",
    actor: { id: 7, roleName: "RECEPTIONIST" },
    body: baseBody({ customerId: 6, staffId: 7 }),
  }));
  const data = h.calls.find(([name]) => name === "booking")[1].data;
  assert.equal(data.customerId, 61);
  assert.equal(data.staffId, 71);
  assert.equal(data.status, "PENDING");
  assert.equal(result.staff.id, 7);
  await assert.rejects(() => createAtomicBooking(harness({ staff: authenticatedStaff }).client, createOptions({
    audience: "STAFF",
    actor: { id: 7, roleName: "RECEPTIONIST" },
    body: baseBody({ staffId: 8 }),
  })), { code: "STAFF_ID_FORBIDDEN" });
});

test("customer and staff creation both persist PENDING and Java guest/locale mappings", async () => {
  for (const scenario of [
    createOptions({ body: baseBody({ bookingForSomeoneElse: false, locale: "VI" }) }),
    createOptions({
      audience: "STAFF",
      actor: { id: 7, roleName: "ADMIN" },
      body: baseBody({ bookingForSomeoneElse: true, locale: "EN" }),
    }),
  ]) {
    const h = scenario.audience === "STAFF"
      ? harness({ staff: { id: 71, userId: 7, isAdmin: true, user: user(7) } })
      : harness();
    await createAtomicBooking(h.client, scenario);
    const data = h.calls.find(([name]) => name === "booking")[1].data;
    assert.equal(data.status, "PENDING");
    assert.equal(data.guestType, scenario.body.bookingForSomeoneElse ? "OTHER" : "SELF");
    assert.equal(data.emailLocale, scenario.body.locale);
    assert.equal(data.arrivalTime, "14:30:00");
  }
});

test("no promotion creates Invoice PENDING and ROOM item using the same tx", async () => {
  const h = harness();
  const result = await createAtomicBooking(h.client, createOptions());
  assert.equal(h.client.transactionCount, 1);
  assert.equal(h.calls.filter(([name]) => name === "transaction").length, 1);
  assert.equal(h.calls.find(([name]) => name === "invoice")[1].data.status, "PENDING");
  assert.equal(h.calls.find(([name]) => name === "invoice-item")[1].data.type, "ROOM");
  assert.equal(h.calls.some(([name]) => name === "snapshots"), false);
  assert.equal(result.status, "PENDING");
  assert.equal(result.finalAmount, 200.2);
  assert.equal(result.remainingAmount, 200.2);
});

test("manual plus automatic promotions reserve separately and persist two snapshots", async () => {
  const manual = promotion();
  const automatic = promotion({
    id: 8,
    name: "Automatic",
    code: null,
    autoApplied: true,
    discountType: "FIXED_AMOUNT",
    discountValue: new Prisma.Decimal("5.00"),
  });
  const h = harness({ promotions: [[manual], [automatic]] });
  const result = await createAtomicBooking(h.client, createOptions({
    body: baseBody({ promotionCode: "SAVE10" }),
  }));
  assert.deepEqual(
    h.calls.filter(([name]) => name === "quota").map(([, query]) => query.values[0]),
    [7, 8],
  );
  const quotaSql = h.calls.find(([name]) => name === "quota")[1].sql;
  assert.match(quotaSql, /`quota_used` < `quota_total`/);
  assert.match(quotaSql, /`is_active` = true/);
  const snapshots = h.calls.find(([name]) => name === "snapshots")[1].data;
  assert.deepEqual(snapshots.map(({ promotionId }) => promotionId), [7, 8]);
  assert.equal(result.finalAmount, 175.18);
});

test("automatic-only promotion is applied and snapshotted", async () => {
  const automatic = promotion({ id: 8, code: null, autoApplied: true });
  const h = harness({ promotions: [[automatic]] });
  await createAtomicBooking(h.client, createOptions());
  assert.equal(h.calls.filter(([name]) => name === "quota").length, 1);
  assert.equal(h.calls.find(([name]) => name === "snapshots")[1].data[0].promotionId, 8);
});

test("quota reservation deduplicates IDs, skips unlimited quota, and fails atomically when exhausted", async () => {
  const tx = { $executeRaw: async () => 1 };
  assert.deepEqual(await reservePromotionQuota(tx, {
    manualPromotion: promotion(),
    autoPromotion: promotion(),
  }), [7]);
  let calls = 0;
  await reservePromotionQuota({ $executeRaw: async () => { calls += 1; } }, {
    manualPromotion: promotion({ quotaTotal: 0 }),
  });
  assert.equal(calls, 0);

  const h = harness({ promotions: [[promotion()]], quotaCount: 0 });
  await assert.rejects(() => createAtomicBooking(h.client, createOptions({
    body: baseBody({ promotionCode: "SAVE10" }),
  })), { code: "PROMOTION_QUOTA_EXHAUSTED" });
  assert.equal(h.calls.some(([name]) => name === "booking"), false);
  assert.equal(h.calls.some(([name]) => name === "invoice"), false);
});

test("booking code conflicts are mapped without leaking Prisma P2002", async () => {
  const conflict = new Error("Unique constraint failed");
  conflict.code = "P2002";
  const h = harness({ bookingError: conflict });
  await assert.rejects(() => createAtomicBooking(h.client, createOptions()), (error) =>
    error instanceof BookingDomainError && error.code === "BOOKING_CODE_CONFLICT" && error.status === 409);
});

test("create response uses Java names and does not expose Prisma internal field names", async () => {
  const h = harness();
  const result = await createAtomicBooking(h.client, createOptions({
    body: baseBody({ bookingForSomeoneElse: true }),
  }));
  assert.equal(result.checkInDate, "2026-09-10");
  assert.equal(result.checkOutDate, "2026-09-12");
  assert.equal(result.estimatedArrivalTime, "14:30:00");
  assert.equal(result.bookingForSomeoneElse, true);
  assert.equal(result.guestName, "Guest Name");
  assert.equal(result.inspected, false);
  assert.equal(result.hasReview, false);
  for (const internal of ["checkIn", "checkOut", "arrivalTime", "guestType", "fullName", "phone", "email"])
    assert.equal(Object.hasOwn(result, internal), false);
});

test("both POST controllers use the shared atomic flow and preserve the Node envelope", async () => {
  const originalTransaction = prisma.$transaction;
  try {
    const customerHarness = harness();
    prisma.$transaction = customerHarness.client.$transaction.bind(customerHarness.client);
    const customerRes = response();
    await customerController.create({ body: baseBody(), user: null }, customerRes);
    assert.equal(customerRes.state.status, 201);
    assert.equal(customerRes.state.body.success, true);
    assert.equal(customerRes.state.body.data.status, "PENDING");

    const staffHarness = harness({
      staff: { id: 71, userId: 7, position: "RECEPTION", isAdmin: false, user: user(7) },
    });
    prisma.$transaction = staffHarness.client.$transaction.bind(staffHarness.client);
    const staffRes = response();
    await staffController.create({
      body: baseBody(),
      user: { id: 7, roleName: "RECEPTIONIST" },
    }, staffRes);
    assert.equal(staffRes.state.status, 201);
    assert.equal(staffRes.state.body.data.status, "PENDING");
    assert.equal(staffRes.state.body.data.staff.id, 7);
  } finally {
    prisma.$transaction = originalTransaction;
  }
});

test("presentation omits unavailable lifecycle data instead of fabricating it", () => {
  const booking = {
    id: 1,
    bookingCode: "BOOK_TEST",
    checkIn: new Date("2026-09-10T00:00:00.000Z"),
    checkOut: new Date("2026-09-11T00:00:00.000Z"),
    status: "PENDING",
    guestType: "SELF",
    fullName: "Guest",
    phone: "0900000000",
    email: null,
    arrivalTime: null,
    refundable: false,
  };
  const response = presentCreatedBooking({
    booking,
    invoice: { id: 2, subtotal: 100, discountAmount: 0, remainingAmount: 100 },
    room: room(),
    customer: null,
    staff: null,
  });
  for (const unavailable of ["inspectionTaskId", "cancelReason", "createdAt"])
    assert.equal(Object.hasOwn(response, unavailable), false);
  assert.equal(response.roomAmount, 0);
  assert.equal(response.depositPaidAmount, 0);
});
