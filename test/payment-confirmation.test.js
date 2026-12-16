import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { paymentRouter } from "../src/routes/payment.routes.js";
import { updatePaymentStatus } from "../src/services/payment/payment.service.js";

function clientFor({
  bookingStatus = "PENDING",
  paymentStatus = "PENDING",
  requestedStatus = "SUCCESS",
  paymentType = "DEPOSIT",
  paymentAmount = "25.00",
  invoiceAmount = "100.00",
  competingPayments = [],
} = {}) {
  const calls = [];
  const payment = {
    id: 4,
    invoiceId: 9,
    amount: new Prisma.Decimal(paymentAmount),
    type: paymentType,
    status: paymentStatus,
    invoice: { id: 9, bookingId: 3, booking: { id: 3, status: bookingStatus } },
  };
  const competitors = competingPayments.map((item) => ({
    amount: new Prisma.Decimal("1.00"),
    method: "TRANSFER",
    paidAt: null,
    ...item,
  }));
  let persistedStatus = paymentStatus;
  const tx = {
    $queryRaw: async (strings, id) => {
      calls.push(["lock", id]);
      return [{ id }];
    },
    payment: {
      findUnique: async () => ({ ...payment, status: persistedStatus }),
      findMany: async () => competitors
        .filter((item) => item.status === "PENDING" && item.type !== "REFUND" && item.id !== payment.id)
        .sort((left, right) => left.id - right.id)
        .map(({ id }) => ({ id })),
      update: async (args) => {
        calls.push(["payment.update", args.data]);
        persistedStatus = requestedStatus;
        return { ...payment, status: requestedStatus };
      },
      updateMany: async ({ where, data }) => {
        const ids = new Set(where.id.in);
        let count = 0;
        for (const item of competitors) {
          if (ids.has(item.id) && item.status === "PENDING" && item.type !== "REFUND") {
            item.status = data.status;
            count += 1;
          }
        }
        calls.push(["payment.updateMany", { ids: [...ids], data }]);
        return { count };
      },
    },
    booking: {
      findFirst: async () => ({
        id: 3,
        status: bookingStatus,
        invoice: {
          id: 9,
          payments: [{ ...payment, status: persistedStatus }],
        },
      }),
      update: async (args) => {
        calls.push(["booking.update", args.data]);
        return { id: 3, status: "CONFIRMED" };
      },
    },
    invoice: {
      findUnique: async () => ({
        id: 9,
        discountAmount: new Prisma.Decimal(0),
        items: [{ unitPrice: new Prisma.Decimal(invoiceAmount), quantity: 1 }],
        payments: [{ ...payment, status: persistedStatus }, ...competitors],
      }),
      update: async (args) => {
        calls.push(["invoice.update", args.data]);
        return { id: 9, ...args.data };
      },
    },
  };
  const client = {
    payment: {
      findUnique: async () => ({ invoiceId: 9, invoice: { bookingId: 3 } }),
    },
    $transaction: async (callback) => callback(tx),
  };
  return { client, calls, competitors };
}

test("persisted SUCCESS Payment confirms PENDING Booking and recalculates Invoice atomically", async () => {
  const { client, calls } = clientFor();
  const sends = [];
  let transactionResolved = false;
  const originalTransaction = client.$transaction;
  client.$transaction = async (callback) => {
    const result = await originalTransaction(callback);
    transactionResolved = true;
    return result;
  };
  const result = await updatePaymentStatus(client, 4, "SUCCESS", {
    sendConfirmationEmail: async (bookingId) => {
      assert.equal(transactionResolved, true);
      sends.push(bookingId);
      return { outcome: "SENT" };
    },
  });
  assert.equal(result.payment.status, "SUCCESS");
  assert.equal(calls.filter(([name]) => name === "booking.update").length, 1);
  assert.deepEqual(calls.find(([name]) => name === "booking.update")[1], { status: "CONFIRMED" });
  assert.ok(calls.filter(([name]) => name === "invoice.update").some(([, data]) => data.status === "ACTIVE"));
  assert.ok(calls.filter(([name]) => name === "invoice.update").some(([, data]) => data.remainingAmount?.equals(75)));
  assert.equal(calls[0][0], "lock");
  assert.deepEqual(sends, [3]);
  assert.equal(Object.hasOwn(result, "newlyConfirmed"), false);
});

test("FAILED Payment never confirms Booking and is excluded from paid totals", async () => {
  const { client, calls } = clientFor({ requestedStatus: "FAILED" });
  const result = await updatePaymentStatus(client, 4, "FAILED", { sendConfirmationEmail: async () => assert.fail() });
  assert.equal(result.payment.status, "FAILED");
  assert.equal(calls.some(([name]) => name === "booking.update"), false);
  const totalsUpdate = calls.filter(([name]) => name === "invoice.update").at(-1)[1];
  assert.ok(totalsUpdate.paidAmount.equals(0));
  assert.ok(totalsUpdate.remainingAmount.equals(100));
});

test("successful Payment never resurrects terminal Booking states", async () => {
  for (const bookingStatus of ["CANCELLED", "NO_SHOW", "CHECKED_IN", "CHECKED_OUT"]) {
    const { client, calls } = clientFor({ bookingStatus });
    await updatePaymentStatus(client, 4, "SUCCESS", { sendConfirmationEmail: async () => assert.fail() });
    assert.equal(calls.some(([name]) => name === "booking.update"), false);
  }
});

test("manual SUCCESS on already CONFIRMED sends zero and sender failure cannot alter committed result", async () => {
  const existing = clientFor({ bookingStatus: "CONFIRMED" });
  let sends = 0;
  const existingResult = await updatePaymentStatus(existing.client, 4, "SUCCESS", {
    sendConfirmationEmail: async () => { sends += 1; },
  });
  assert.equal(existingResult.payment.status, "SUCCESS");
  assert.equal(sends, 0);

  const pending = clientFor();
  const result = await updatePaymentStatus(pending.client, 4, "SUCCESS", {
    sendConfirmationEmail: async () => { throw new Error("unexpected"); },
  });
  assert.equal(result.payment.status, "SUCCESS");
  assert.equal(pending.calls.filter(([name]) => name === "booking.update").length, 1);
});

test("customer-facing Payment router exposes no manual status update", () => {
  const route = paymentRouter.stack.find((layer) => layer.route?.path === "/:id" && layer.route.methods.patch);
  assert.equal(route, undefined);
});

test("generic status update cannot complete a REFUND", async () => {
  const { client, calls } = clientFor({ paymentType: "REFUND" });
  await assert.rejects(
    updatePaymentStatus(client, 4, "SUCCESS"),
    (error) => error.code === "REFUND_STATUS_REQUIRES_DEDICATED_FLOW",
  );
  assert.equal(calls.some(([name]) => name.endsWith(".update")), false);
});

test("manual full settlement fails only other PENDING collection Payments in stable ID order", async () => {
  const fixture = clientFor({
    paymentAmount: "100.00",
    competingPayments: [
      { id: 8, invoiceId: 9, type: "ROOM_PAYMENT", status: "PENDING" },
      { id: 6, invoiceId: 9, type: "DEPOSIT", status: "PENDING" },
      { id: 7, invoiceId: 9, type: "REFUND", status: "PENDING" },
      { id: 9, invoiceId: 9, type: "SERVICE_PAYMENT", status: "SUCCESS" },
      { id: 10, invoiceId: 9, type: "ROOM_PAYMENT", status: "FAILED" },
    ],
  });

  const result = await updatePaymentStatus(fixture.client, 4, "SUCCESS", { sendConfirmationEmail: async () => {} });

  assert.equal(result.payment.status, "SUCCESS");
  assert.deepEqual(fixture.competitors.map(({ id, status }) => [id, status]), [
    [8, "FAILED"], [6, "FAILED"], [7, "PENDING"], [9, "SUCCESS"], [10, "FAILED"],
  ]);
  const lockedIds = fixture.calls.filter(([name]) => name === "lock").map(([, id]) => id);
  assert.deepEqual(lockedIds.slice(0, 3), [3, 9, 4]);
  assert.deepEqual(lockedIds.slice(-2), [6, 8]);
  assert.deepEqual(fixture.calls.find(([name]) => name === "payment.updateMany")[1].ids, [6, 8]);
});

test("manual partial settlement preserves competing PENDING collection Payments", async () => {
  const fixture = clientFor({
    paymentAmount: "30.00",
    competingPayments: [{ id: 6, invoiceId: 9, type: "ROOM_PAYMENT", status: "PENDING" }],
  });
  const result = await updatePaymentStatus(fixture.client, 4, "SUCCESS", { sendConfirmationEmail: async () => {} });
  assert.equal(result.invoice.remainingAmount.equals(70), true);
  assert.equal(fixture.competitors[0].status, "PENDING");
  assert.equal(fixture.calls.some(([name]) => name === "payment.updateMany"), false);
});
