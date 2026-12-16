import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { adminBookingsRouter } from "../src/routes/booking.routes.js";
import {
  calculateCheckInFinancials,
  checkInBooking,
  checkInBookingInTransaction,
  mapBookingCheckInError,
} from "../src/services/booking/stay.service.js";
import {
  mapBookingReassignmentRequest,
} from "../src/services/booking/reassign.service.js";

const money = (value) => new Prisma.Decimal(value);

function fullBooking({ status = "CONFIRMED", roomId = 4, invoice = undefined } = {}) {
  return {
    id: 8,
    roomId,
    status,
    checkIn: new Date("2035-01-01T00:00:00.000Z"),
    checkOut: new Date("2035-01-03T00:00:00.000Z"),
    invoice: invoice === undefined
      ? {
          id: 12,
          status: "ACTIVE",
          discountAmount: money("20.00"),
          paidAmount: money("9999.00"),
          items: [{ type: "ROOM", unitPrice: money("60.00"), quantity: 2 }],
          payments: [
            { type: "DEPOSIT", status: "SUCCESS", amount: money("40.00") },
            { type: "ROOM_PAYMENT", status: "SUCCESS", amount: money("60.00") },
          ],
        }
      : invoice,
  };
}

function transaction({ status = "CONFIRMED", room = { id: 4, status: "VACANT_DIRTY" }, invoice } = {}) {
  const calls = [];
  const complete = fullBooking({ status, invoice });
  let bookingReads = 0;
  const tx = {
    $queryRaw: async (strings, id) => {
      calls.push(["lock", strings.join("?"), id]);
      return [{ id }];
    },
    booking: {
      findFirst: async (args) => {
        calls.push(["booking.findFirst", args]);
        bookingReads += 1;
        return bookingReads === 1
          ? (status === "NO_SHOW" ? null : { id: 8, roomId: 4, status })
          : complete;
      },
      update: async (args) => {
        calls.push(["booking.update", args]);
        return { ...complete, status: "CHECKED_IN" };
      },
    },
    room: {
      findFirst: async (args) => {
        calls.push(["room.findFirst", args]);
        return room;
      },
      update: async (args) => {
        calls.push(["room.update", args]);
        return { ...room, ...args.data };
      },
    },
    invoice: {
      update: async (args) => {
        calls.push(["invoice.update", args]);
        return { id: 12, ...args.data };
      },
    },
  };
  return { tx, calls };
}

test("check-in financial gate uses ROOM items minus discount and SUCCESS DEPOSIT + ROOM_PAYMENT", () => {
  const result = calculateCheckInFinancials(fullBooking().invoice);
  assert.ok(result.roomAmount.equals("120.00"));
  assert.ok(result.requiredRoomAmount.equals("100.00"));
  assert.ok(result.successfulRoomPayment.equals("100.00"));
  assert.equal(result.eligible, true);
});

test("SERVICE_PAYMENT, REFUND, PENDING, FAILED and transitional paidAmount do not qualify", () => {
  const invoice = {
    discountAmount: money("0.00"),
    paidAmount: money("999999.00"),
    items: [{ type: "ROOM", unitPrice: money("100.00"), quantity: 1 }],
    payments: [
      { type: "SERVICE_PAYMENT", status: "SUCCESS", amount: money("1000.00") },
      { type: "REFUND", status: "SUCCESS", amount: money("1000.00") },
      { type: "DEPOSIT", status: "PENDING", amount: money("1000.00") },
      { type: "ROOM_PAYMENT", status: "FAILED", amount: money("1000.00") },
    ],
  };
  const result = calculateCheckInFinancials(invoice);
  assert.ok(result.successfulRoomPayment.equals(0));
  assert.equal(result.eligible, false);
});

test("a sufficient SUCCESS DEPOSIT or SUCCESS ROOM_PAYMENT independently qualifies", () => {
  for (const type of ["DEPOSIT", "ROOM_PAYMENT"]) {
    const result = calculateCheckInFinancials({
      discountAmount: money(0),
      items: [{ type: "ROOM", unitPrice: money(100), quantity: 1 }],
      payments: [{ type, status: "SUCCESS", amount: money(100) }],
    });
    assert.ok(result.successfulRoomPayment.equals(100));
    assert.equal(result.eligible, true);
  }
});

test("below exact and above required amounts use Decimal-safe comparison", () => {
  const invoice = {
    discountAmount: money("33.33"),
    items: [{ type: "ROOM", unitPrice: money("66.665"), quantity: 2 }],
    payments: [],
  };
  assert.ok(calculateCheckInFinancials(invoice).requiredRoomAmount.equals("100.01"));
  invoice.payments = [{ type: "DEPOSIT", status: "SUCCESS", amount: money("100.00") }];
  assert.equal(calculateCheckInFinancials(invoice).eligible, false);
  invoice.payments.push({ type: "ROOM_PAYMENT", status: "SUCCESS", amount: money("0.01") });
  assert.equal(calculateCheckInFinancials(invoice).eligible, true);
  invoice.payments.push({ type: "ROOM_PAYMENT", status: "SUCCESS", amount: money("5.00") });
  assert.equal(calculateCheckInFinancials(invoice).eligible, true);
});

test("a discount covering the ROOM total requires no Payment exactly as Java", () => {
  const result = calculateCheckInFinancials({
    discountAmount: money("150.00"),
    items: [{ type: "ROOM", unitPrice: money("100.00"), quantity: 1 }],
    payments: [],
  });
  assert.ok(result.requiredRoomAmount.equals(0));
  assert.equal(result.eligible, true);
});

test("successful check-in locks Booking then Room and commits all mutations in one transaction", async () => {
  const { tx, calls } = transaction();
  const result = await checkInBookingInTransaction(tx, 8);
  assert.equal(result.status, "CHECKED_IN");
  const locks = calls.filter(([name]) => name === "lock");
  assert.match(locks[0][1], /SELECT id FROM Booking WHERE id = \? FOR UPDATE/);
  assert.match(locks[1][1], /SELECT id FROM Room WHERE id = \? FOR UPDATE/);
  assert.ok(calls.find(([name]) => name === "room.update")[1].data.status === "OCCUPIED_CLEAN");
  assert.ok(calls.find(([name]) => name === "invoice.update")[1].data.status === "ACTIVE");
  assert.ok(calls.find(([name]) => name === "booking.update")[1].data.status === "CHECKED_IN");
  assert.equal(calls.filter(([name]) => name === "booking.findFirst").length, 2);
});

test("there is no check-in calendar-date gate", async () => {
  const { tx } = transaction();
  assert.equal((await checkInBookingInTransaction(tx, 8)).status, "CHECKED_IN");
});

test("CONFIRMED and OVERDUE may check in; terminal/other states remain rejected", async () => {
  assert.equal((await checkInBookingInTransaction(transaction({ status: "OVERDUE" }).tx, 8)).status, "CHECKED_IN");
  for (const status of ["PENDING", "CANCELLED", "CHECKED_OUT", "CHECKED_IN", "NO_SHOW"]) {
    const { tx, calls } = transaction({ status });
    await assert.rejects(
      checkInBookingInTransaction(tx, 8),
      (error) => error.code === (status === "NO_SHOW" ? "BOOKING_NOT_FOUND" : "INVALID_BOOKING_STATUS"),
    );
    assert.equal(calls.some(([name]) => name.endsWith(".update")), false);
  }
});

test("missing Invoice, insufficient payment and inactive/missing Room fail before mutation", async () => {
  const missingRoom = transaction({ room: null });
  await assert.rejects(checkInBookingInTransaction(missingRoom.tx, 8), (error) => error.code === "ROOM_NOT_FOUND");
  assert.equal(missingRoom.calls.some(([name]) => name.endsWith(".update")), false);

  const missingInvoice = transaction({ invoice: null });
  await assert.rejects(checkInBookingInTransaction(missingInvoice.tx, 8), (error) => error.code === "INVOICE_NOT_FOUND");
  assert.equal(missingInvoice.calls.some(([name]) => name.endsWith(".update")), false);

  const unpaidInvoice = {
    id: 12,
    discountAmount: money(0),
    items: [{ type: "ROOM", unitPrice: money(100), quantity: 1 }],
    payments: [],
  };
  const unpaid = transaction({ invoice: unpaidInvoice });
  await assert.rejects(checkInBookingInTransaction(unpaid.tx, 8), (error) => error.code === "ROOM_PAYMENT_REQUIRED_FOR_CHECKIN");
  assert.equal(unpaid.calls.some(([name]) => name.endsWith(".update")), false);
});

test("wrapper opens one transaction with no nested transaction or retry", async () => {
  const { tx } = transaction();
  let transactionCount = 0;
  const client = { $transaction: async (callback) => {
    transactionCount += 1;
    return callback(tx);
  } };
  assert.equal((await checkInBooking(client, 8)).status, "CHECKED_IN");
  assert.equal(transactionCount, 1);
});

test("focused route requires BOOKING_UPDATE and generic PATCH cannot perform CHECKED_IN", () => {
  const focused = adminBookingsRouter.stack.find(
    (layer) => layer.route?.path === "/:id/check-in" && layer.route.methods.patch,
  );
  assert.ok(focused);
  assert.equal(focused.route.stack[1].handle.requiredPermission, "BOOKING_UPDATE");
  assert.throws(
    () => mapBookingReassignmentRequest({ status: "CHECKED_IN" }),
    (error) => error.code === "INVALID_BOOKING_UPDATE",
  );
});

test("check-in domain errors are normalized and unexpected database errors stay private", () => {
  assert.deepEqual(
    mapBookingCheckInError({ code: "BOOKING_NOT_FOUND", message: "Booking not found" }),
    { status: 404, message: "Booking not found" },
  );
  assert.deepEqual(
    mapBookingCheckInError({ code: "ROOM_PAYMENT_REQUIRED_FOR_CHECKIN", message: "Room payment required for check-in" }),
    { status: 400, message: "Room payment required for check-in" },
  );
  assert.deepEqual(
    mapBookingCheckInError(new Error("SELECT secret failed")),
    { status: 500, message: "Internal server error" },
  );
});
