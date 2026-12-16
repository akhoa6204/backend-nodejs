import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../src/config/prisma.js";
import * as bookingReadController from "../src/controllers/booking.controller.js";
import * as customerInvoiceController from "../src/controllers/invoice.controller.js";
import { bookingReadInclude, presentBooking } from "../src/presenters/booking.presenter.js";
import { bookingPaginationMeta } from "../src/validators/booking.validator.js";
import { adminBookingsRouter, bookingsRouter } from "../src/routes/booking.routes.js";
import { customerInvoiceRoutes } from "../src/routes/invoice.routes.js";

const money = (value) => new Prisma.Decimal(value);

const customerBookingController = {
  getById: bookingReadController.getCustomerBookingById,
  list: bookingReadController.listCustomerBookings,
};
const staffBookingController = {
  getById: bookingReadController.getStaffBookingById,
  list: bookingReadController.listStaffBookings,
};

function bookingFixture(overrides = {}) {
  return {
    id: 10,
    bookingCode: "BOOK_A",
    customerId: 101,
    staffId: 201,
    roomId: 1,
    checkIn: new Date("2026-09-10T00:00:00.000Z"),
    checkOut: new Date("2026-09-12T00:00:00.000Z"),
    arrivalTime: "14:30:00",
    guestType: "OTHER",
    fullName: "Guest A",
    phone: "0900000001",
    email: "guest-a@example.com",
    emailLocale: "VI",
    refundable: false,
    status: "CONFIRMED",
    createdAt: new Date("2026-09-01T00:00:00.000Z"),
    updatedAt: new Date("2026-09-02T00:00:00.000Z"),
    room: {
      id: 1,
      name: "101",
      roomType: {
        id: 2,
        name: "Deluxe",
        description: "Deluxe room",
        capacity: 2,
        basePrice: money("100.00"),
        amenities: [{ amenity: { id: 3, code: "WIFI", label: "Wi-Fi" } }],
        images: [{ id: 4, url: "https://example.com/room.jpg", publicId: "room/4", alt: "Room", isPrimary: true }],
      },
    },
    customer: {
      id: 101,
      userId: 1,
      user: { id: 1, fullName: "Customer A", email: "a@example.com", phone: "0900000011", isActive: true, passwordHash: "hidden" },
    },
    staff: {
      id: 201,
      userId: 9,
      position: "RECEPTION",
      isAdmin: false,
      user: { id: 9, fullName: "Staff", email: "staff@example.com", phone: "0900000099", isActive: true, passwordHash: "hidden" },
    },
    invoice: {
      id: 301,
      invoiceCode: "INV_A",
      subtotal: money("250.00"),
      discountAmount: money("30.00"),
      remainingAmount: money("135.00"),
      discount: money("999.00"),
      paidAmount: money("999.00"),
      items: [
        { id: 1, type: "ROOM", quantity: 2, unitPrice: money("100.00") },
        { id: 2, type: "SERVICE", quantity: 1, unitPrice: money("50.00") },
      ],
      payments: [
        { status: "SUCCESS", type: "DEPOSIT", amount: money("20.00") },
        { status: "SUCCESS", type: "ROOM_PAYMENT", amount: money("50.00") },
        { status: "SUCCESS", type: "SERVICE_PAYMENT", amount: money("10.00") },
        { status: "SUCCESS", type: "REFUND", amount: money("5.00") },
        { status: "FAILED", type: "ROOM_PAYMENT", amount: money("500.00") },
      ],
      invoicePromotions: [{ id: 1, discountAmount: money("30.00") }],
    },
    review: { id: 401 },
    housekeepingTasks: [{ id: 501, status: "DONE" }],
    cancelReason: {
      id: 601,
      bookingId: 10,
      content: "Plans changed",
      staffCancel: false,
      createdAt: new Date("2026-09-03T00:00:00.000Z"),
      updatedAt: new Date("2026-09-03T00:00:00.000Z"),
      cancelledBy: {
        id: 1,
        type: "CUSTOMER",
        fullName: "Customer A",
        email: "a@example.com",
        phone: "0900000011",
        isActive: true,
        passwordHash: "hidden",
        staff: null,
      },
    },
    ...overrides,
  };
}

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

async function invoke(handler, { user = { id: 1 }, params = {}, query = {} } = {}) {
  const res = response();
  await handler({ user, params, query }, res);
  return res.state;
}

const originals = {};
test.beforeEach(() => {
  originals.customerFindUnique = prisma.customer.findUnique;
  originals.bookingFindFirst = prisma.booking.findFirst;
  originals.bookingFindMany = prisma.booking.findMany;
  originals.bookingCount = prisma.booking.count;
  originals.invoiceFindFirst = prisma.invoice.findFirst;
});
test.afterEach(() => {
  prisma.customer.findUnique = originals.customerFindUnique;
  prisma.booking.findFirst = originals.bookingFindFirst;
  prisma.booking.findMany = originals.bookingFindMany;
  prisma.booking.count = originals.bookingCount;
  prisma.invoice.findFirst = originals.invoiceFindFirst;
});

test("authoritative BookingResponse maps Java names and excludes raw Prisma/auth fields", () => {
  const result = presentBooking(bookingFixture());
  assert.equal(result.bookingCode, "BOOK_A");
  assert.equal(result.checkInDate, "2026-09-10");
  assert.equal(result.checkOutDate, "2026-09-12");
  assert.equal(result.estimatedArrivalTime, "14:30:00");
  assert.equal(result.bookingForSomeoneElse, true);
  assert.equal(result.guestName, "Guest A");
  assert.equal(result.room.id, 1);
  assert.equal(result.room.roomType.roomTypeImages[0].thumbnail, true);
  assert.deepEqual(result.room.roomType.amenities[0], { id: 3, label: "Wi-Fi" });
  assert.equal(result.customer.id, 1);
  assert.equal(result.staff.roleName, "RECEPTIONIST");
  assert.equal(result.inspected, true);
  assert.equal(result.inspectionTaskId, 501);
  assert.equal(result.hasReview, true);
  assert.equal(result.cancelReason.reason, "Plans changed");
  assert.equal(result.cancelReason.cancelledBy.id, 1);
  for (const key of ["guestType", "fullName", "phone", "email", "checkIn", "checkOut", "createdAt", "updatedAt"])
    assert.equal(Object.hasOwn(result, key), false);
  assert.equal(Object.hasOwn(result.customer, "passwordHash"), false);
  assert.equal(Object.hasOwn(result.staff, "passwordHash"), false);
});

test("financial mapping uses Invoice items/new fields and explicit Payment type filters", () => {
  const result = presentBooking(bookingFixture());
  assert.equal(result.finalAmount, 220);
  assert.equal(result.remainingAmount, 135);
  assert.equal(result.roomAmount, 200);
  assert.equal(result.roomDiscountAmount, 30);
  assert.equal(result.roomFinalAmount, 170);
  assert.equal(result.depositPaidAmount, 20);
  assert.equal(result.roomPaymentPaidAmount, 70);
});

test("date mapping is stable when the server timezone changes", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    assert.equal(presentBooking(bookingFixture()).checkInDate, "2026-09-10");
    process.env.TZ = "Asia/Ho_Chi_Minh";
    assert.equal(presentBooking(bookingFixture()).checkInDate, "2026-09-10");
  } finally {
    process.env.TZ = previous;
  }
});

test("missing optional relations produce Java-compatible booleans/null omission", () => {
  const result = presentBooking(bookingFixture({
    staff: null,
    invoice: null,
    review: null,
    housekeepingTasks: [],
    cancelReason: null,
  }));
  assert.equal(result.inspected, false);
  assert.equal(result.hasReview, false);
  for (const key of ["staff", "inspectionTaskId", "cancelReason", "finalAmount"])
    assert.equal(Object.hasOwn(result, key), false);
});

test("Customer A can read A and Customer B can read B through ownership-aware queries", async () => {
  prisma.customer.findUnique = async ({ where }) => ({ id: where.userId + 100 });
  prisma.booking.findFirst = async ({ where }) => {
    if (where.id === 10 && where.customerId === 101) return bookingFixture();
    if (where.id === 20 && where.customerId === 102) {
      return bookingFixture({ id: 20, bookingCode: "BOOK_B", customerId: 102 });
    }
    return null;
  };
  const a = await invoke(customerBookingController.getById, { user: { id: 1 }, params: { id: "10" } });
  const b = await invoke(customerBookingController.getById, { user: { id: 2 }, params: { id: "20" } });
  assert.equal(a.status, 200);
  assert.equal(a.body.data.bookingCode, "BOOK_A");
  assert.equal(b.status, 200);
  assert.equal(b.body.data.bookingCode, "BOOK_B");
});

test("cross-customer numeric ID guessing returns the same not-found response", async () => {
  prisma.customer.findUnique = async ({ where }) => ({ id: where.userId + 100 });
  prisma.booking.findFirst = async () => null;
  const aReadsB = await invoke(customerBookingController.getById, { user: { id: 1 }, params: { id: "20" } });
  const bReadsA = await invoke(customerBookingController.getById, { user: { id: 2 }, params: { id: "10" } });
  const missing = await invoke(customerBookingController.getById, { user: { id: 1 }, params: { id: "999" } });
  for (const state of [aReadsB, bReadsA, missing]) {
    assert.equal(state.status, 404);
    assert.equal(state.body.message, "Booking not found");
  }
});

test("customer detail query combines ID, ownership and NO_SHOW exclusion", async () => {
  prisma.customer.findUnique = async () => ({ id: 101 });
  let args;
  prisma.booking.findFirst = async (value) => { args = value; return bookingFixture(); };
  await invoke(customerBookingController.getById, { params: { id: "10" } });
  assert.deepEqual(args.where, { id: 10, customerId: 101, status: { not: "NO_SHOW" } });
  assert.strictEqual(args.include, bookingReadInclude);
});

test("invalid Booking IDs and authenticated Users without Customer profiles are safe", async () => {
  assert.equal((await invoke(customerBookingController.getById, { params: { id: "abc" } })).status, 400);
  prisma.customer.findUnique = async () => null;
  const detail = await invoke(customerBookingController.getById, { params: { id: "10" } });
  const list = await invoke(customerBookingController.list, { query: {} });
  assert.equal(detail.status, 404);
  assert.equal(list.status, 404);
});

test("customer list scopes ownership/search before pagination and returns top-level Java metadata", async () => {
  prisma.customer.findUnique = async () => ({ id: 101 });
  let findArgs;
  let countArgs;
  prisma.booking.findMany = async (args) => { findArgs = args; return [bookingFixture()]; };
  prisma.booking.count = async (args) => { countArgs = args; return 11; };
  const state = await invoke(customerBookingController.list, {
    query: { page: "2", limit: "5", q: "guest" },
  });
  assert.equal(state.status, 200);
  assert.equal(state.body.data.length, 1);
  assert.deepEqual(state.body.pagination, {
    page: 2, limit: 5, total: 11, totalPages: 3, hasPrev: true, hasNext: true,
  });
  assert.equal(findArgs.where.customerId, 101);
  assert.deepEqual(findArgs.where.status, { not: "NO_SHOW" });
  assert.deepEqual(findArgs.where.OR.map((item) => Object.keys(item)[0]), [
    "bookingCode", "fullName", "phone", "email",
  ]);
  assert.deepEqual(countArgs.where, findArgs.where);
  assert.equal(findArgs.skip, 5);
  assert.equal(findArgs.take, 5);
});

test("customer list supports an empty first page with Java totalPages semantics", async () => {
  prisma.customer.findUnique = async () => ({ id: 101 });
  prisma.booking.findMany = async () => [];
  prisma.booking.count = async () => 0;
  const state = await invoke(customerBookingController.list);
  assert.deepEqual(state.body.data, []);
  assert.equal(state.body.pagination.totalPages, 0);
  assert.equal(state.body.pagination.page, 1);
  assert.equal(state.body.pagination.limit, 10);
  assert.deepEqual(bookingPaginationMeta({ page: 1, limit: 10, total: 0 }), state.body.pagination);
});

test("authorized staff list searches only Booking code/name and excludes NO_SHOW", async () => {
  let args;
  prisma.booking.findMany = async (value) => { args = value; return [bookingFixture()]; };
  prisma.booking.count = async () => 1;
  const state = await invoke(staffBookingController.list, {
    user: { id: 9, permissions: ["BOOKING_READ"] },
    query: { q: "BOOK", page: "1", limit: "10" },
  });
  assert.equal(state.status, 200);
  assert.deepEqual(args.where.OR.map((item) => Object.keys(item)[0]), ["bookingCode", "fullName"]);
  assert.deepEqual(args.where.status, { not: "NO_SHOW" });
  assert.equal(state.body.pagination.total, 1);
});

test("authorized staff detail is global but hides NO_SHOW", async () => {
  let args;
  prisma.booking.findFirst = async (value) => { args = value; return bookingFixture(); };
  const state = await invoke(staffBookingController.getById, {
    user: { id: 9 },
    params: { id: "10" },
  });
  assert.equal(state.status, 200);
  assert.deepEqual(args.where, { id: 10, status: { not: "NO_SHOW" } });
  assert.equal(Object.hasOwn(args.where, "customerId"), false);
});

function routeLayer(router, path, method) {
  return router.stack.find((layer) =>
    layer.route?.path === path && layer.route.methods[method]);
}

test("Booking reads require auth and staff reads retain BOOKING_READ middleware", async () => {
  const customerDetail = routeLayer(bookingsRouter, "/:id", "get");
  const customerList = routeLayer(bookingsRouter, "/", "get");
  for (const route of [customerDetail, customerList]) {
    const res = response();
    await route.route.stack[0].handle({ headers: {} }, res, () => assert.fail("anonymous read passed auth"));
    assert.equal(res.state.status, 401);
  }
  for (const path of ["/", "/:id"]) {
    const route = routeLayer(adminBookingsRouter, path, "get");
    assert.equal(route.route.stack[1].handle.requiredPermission, "BOOKING_READ");
  }
});

test("missing BOOKING_READ is rejected while authorized staff pass", () => {
  const route = routeLayer(adminBookingsRouter, "/:id", "get");
  const permission = route.route.stack[1].handle;
  const denied = response();
  permission({ user: { roleName: "HOUSEKEEPING" } }, denied, () => assert.fail("permission bypass"));
  assert.equal(denied.state.status, 403);
  let passed = false;
  permission({ user: { roleName: "RECEPTIONIST" } }, response(), () => { passed = true; });
  assert.equal(passed, true);
});

test("customer Invoice read is authenticated and ownership-aware", async () => {
  const route = routeLayer(customerInvoiceRoutes, "/:id", "get");
  const anonymous = response();
  await route.route.stack[0].handle({ headers: {} }, anonymous, () => assert.fail("anonymous invoice read passed"));
  assert.equal(anonymous.state.status, 401);

  let args;
  prisma.invoice.findFirst = async (value) => {
    args = value;
    return { id: 301, subtotal: 250, discount: 30, tax: 0, paidAmount: 70 };
  };
  const owner = await invoke(customerInvoiceController.getById, {
    user: { id: 1 },
    params: { id: "301" },
  });
  assert.equal(owner.status, 200);
  assert.deepEqual(args.where, {
    id: 301,
    booking: { customer: { userId: 1 } },
  });
});

test("cross-customer and missing Invoices share not-found behavior", async () => {
  prisma.invoice.findFirst = async () => null;
  const crossCustomer = await invoke(customerInvoiceController.getById, {
    user: { id: 2 }, params: { id: "301" },
  });
  const missing = await invoke(customerInvoiceController.getById, {
    user: { id: 1 }, params: { id: "999" },
  });
  for (const state of [crossCustomer, missing]) {
    assert.equal(state.status, 404);
    assert.equal(state.body.message, "Invoice not found");
  }
});
