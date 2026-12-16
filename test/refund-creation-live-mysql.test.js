import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import { completeCashRefund, createRefundPayment } from "../src/services/payment/refund.service.js";
import { calculateRefundBalances } from "../src/services/payment/refund.service.js";
import { recalculateInvoice } from "../src/services/invoice.service.js";

const live = process.env.RUN_LIVE_MYSQL_REFUND === "1";
const liveTest = (name, fn) => test(name, { skip: !live }, fn);
const fixtures = [];

async function fixture(amount = "1000.00") {
  const token = randomUUID().replaceAll("-", "");
  const user = await prisma.user.create({
    data: {
      fullName: "Phase 7.10D Verification",
      email: `p710d-${token}@example.invalid`,
      passwordHash: "not-a-login-account",
      type: "STAFF",
    },
  });
  const roomType = await prisma.roomType.create({
    data: {
      name: `P710D-${token}`,
      capacity: 2,
      description: "Phase 7.10D isolated live fixture",
      basePrice: amount,
    },
  });
  const room = await prisma.room.create({
    data: { name: `P710DR-${token.slice(0, 12)}`, roomTypeId: roomType.id },
  });
  const booking = await prisma.booking.create({
    data: {
      bookingCode: `P710DB${token}`,
      roomId: room.id,
      status: "CHECKED_OUT",
      checkIn: new Date("2026-12-10T00:00:00.000Z"),
      checkOut: new Date("2026-12-11T00:00:00.000Z"),
      fullName: "Phase 7.10D Verification",
      phone: "0000000000",
    },
  });
  const invoice = await prisma.invoice.create({
    data: {
      invoiceCode: `P710DI${token}`,
      bookingId: booking.id,
      status: "DONE",
      subtotal: amount,
      paidAmount: amount,
      remainingAmount: 0,
      paidAt: new Date(),
      items: {
        create: {
          type: "ROOM",
          quantity: 1,
          unitPrice: amount,
          totalPrice: amount,
          description: "Phase 7.10 refund accounting verification",
        },
      },
      payments: {
        create: {
          type: "ROOM_PAYMENT",
          status: "SUCCESS",
          method: "TRANSFER",
          amount,
          paidAt: new Date(),
        },
      },
    },
    include: { payments: true },
  });
  fixtures.push({ bookingId: booking.id, invoiceId: invoice.id, roomId: room.id, roomTypeId: roomType.id, userId: user.id });
  return { user, booking, invoice, originalPayment: invoice.payments[0] };
}

test.after(async () => {
  if (!live) return;
  for (const ids of fixtures.reverse()) {
    await prisma.payment.deleteMany({
      where: { invoiceId: ids.invoiceId, type: "REFUND" },
    });
    await prisma.booking.deleteMany({ where: { id: ids.bookingId } });
    await prisma.user.deleteMany({ where: { id: ids.userId } });
    await prisma.room.deleteMany({ where: { id: ids.roomId } });
    await prisma.roomType.deleteMany({ where: { id: ids.roomTypeId } });
  }
  await prisma.$disconnect();
});

liveTest("live refund persists self relation, creator, reservation, and no lifecycle mutation", async () => {
  const value = await fixture();
  const beforeBooking = await prisma.booking.findUnique({ where: { id: value.booking.id } });
  const beforeInvoice = await prisma.invoice.findUnique({ where: { id: value.invoice.id } });
  const refund = await createRefundPayment(prisma, {
    originalPaymentId: value.originalPayment.id,
    amount: "250.25",
    method: "CASH",
    refundReason: "  verified partial refund  ",
    createdByUserId: value.user.id,
  });
  const persisted = await prisma.payment.findUnique({
    where: { id: refund.id },
    include: { originalPayment: true, createdBy: true },
  });
  assert.equal(persisted.originalPayment.id, value.originalPayment.id);
  assert.equal(persisted.createdBy.id, value.user.id);
  assert.equal(persisted.refundReason, "verified partial refund");
  assert.equal(persisted.status, "PENDING");
  assert.equal(persisted.expiredAt, null);
  assert.deepEqual(
    await prisma.booking.findUnique({ where: { id: value.booking.id } }),
    beforeBooking,
  );
  assert.deepEqual(
    await prisma.invoice.findUnique({ where: { id: value.invoice.id } }),
    beforeInvoice,
  );
});

liveTest("simultaneous over-refund serializes to one success and one conflict", async () => {
  const value = await fixture();
  const request = () => createRefundPayment(prisma, {
    originalPaymentId: value.originalPayment.id,
    amount: "700.00",
    method: "TRANSFER",
    refundReason: "concurrency verification",
    createdByUserId: value.user.id,
  });
  const results = await Promise.allSettled([request(), request()]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.equal(rejected.reason.code, "REFUND_AMOUNT_EXCEEDS_BALANCE");
  const refunds = await prisma.payment.findMany({
    where: { originalPaymentId: value.originalPayment.id, type: "REFUND" },
  });
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].amount.toFixed(2), "700.00");
});

liveTest("live accounting excludes SUCCESS REFUND without reopening Invoice or Booking", async () => {
  const value = await fixture();
  const beforeBooking = await prisma.booking.findUnique({ where: { id: value.booking.id } });
  const beforeInvoice = await prisma.invoice.findUnique({ where: { id: value.invoice.id } });
  await prisma.payment.createMany({
    data: [
      {
        invoiceId: value.invoice.id,
        originalPaymentId: value.originalPayment.id,
        createdByUserId: value.user.id,
        type: "REFUND",
        status: "SUCCESS",
        method: "CASH",
        amount: "300.00",
        refundReason: "successful accounting fixture",
        paidAt: new Date(),
      },
      {
        invoiceId: value.invoice.id,
        originalPaymentId: value.originalPayment.id,
        createdByUserId: value.user.id,
        type: "REFUND",
        status: "PENDING",
        method: "TRANSFER",
        amount: "200.00",
        refundReason: "pending accounting fixture",
      },
    ],
  });
  const recalculated = await recalculateInvoice(prisma, value.invoice.id);
  const payments = await prisma.payment.findMany({ where: { invoiceId: value.invoice.id } });
  const balances = calculateRefundBalances(payments);
  const afterBooking = await prisma.booking.findUnique({ where: { id: value.booking.id } });
  assert.equal(recalculated.invoice.status, "DONE");
  assert.equal(recalculated.invoice.paidAt.toISOString(), beforeInvoice.paidAt.toISOString());
  assert.equal(recalculated.invoice.paidAmount.toFixed(2), "1000.00");
  assert.equal(recalculated.invoice.remainingAmount.toFixed(2), "0.00");
  assert.equal(balances.successfulRefunded.toFixed(2), "300.00");
  assert.equal(balances.reservedRefund.toFixed(2), "200.00");
  assert.equal(balances.refundableBalance.toFixed(2), "500.00");
  assert.equal(afterBooking.status, beforeBooking.status);
});

liveTest("CASH SUCCESS and FAILED completion persist exact accounting semantics", async () => {
  const successValue = await fixture();
  const successRefund = await createRefundPayment(prisma, {
    originalPaymentId: successValue.originalPayment.id, amount: "300.00", method: "CASH",
    refundReason: "cash success", createdByUserId: successValue.user.id,
  });
  const beforeSuccessInvoice = await prisma.invoice.findUnique({ where: { id: successValue.invoice.id } });
  const completed = await completeCashRefund(prisma, { refundId: successRefund.id, status: "SUCCESS" });
  assert.equal(completed.status, "SUCCESS");
  assert.ok(completed.paidAt instanceof Date);
  const successPayments = await prisma.payment.findMany({ where: { invoiceId: successValue.invoice.id } });
  const successBalances = calculateRefundBalances(successPayments);
  assert.equal(successBalances.grossCollected.toFixed(2), "1000.00");
  assert.equal(successBalances.successfulRefunded.toFixed(2), "300.00");
  assert.equal(successBalances.reservedRefund.toFixed(2), "0.00");
  assert.equal(successBalances.refundableBalance.toFixed(2), "700.00");
  const afterSuccessInvoice = await prisma.invoice.findUnique({ where: { id: successValue.invoice.id } });
  assert.equal(afterSuccessInvoice.status, beforeSuccessInvoice.status);
  assert.equal(afterSuccessInvoice.paidAt.toISOString(), beforeSuccessInvoice.paidAt.toISOString());
  assert.equal(afterSuccessInvoice.paidAmount.toFixed(2), "1000.00");
  assert.equal(afterSuccessInvoice.remainingAmount.toFixed(2), "0.00");

  const failedValue = await fixture();
  const failedRefund = await createRefundPayment(prisma, {
    originalPaymentId: failedValue.originalPayment.id, amount: "200.00", method: "CASH",
    refundReason: "cash failed", createdByUserId: failedValue.user.id,
  });
  const failed = await completeCashRefund(prisma, { refundId: failedRefund.id, status: "FAILED" });
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.paidAt, null);
  const failedBalances = calculateRefundBalances(
    await prisma.payment.findMany({ where: { invoiceId: failedValue.invoice.id } }),
  );
  assert.equal(failedBalances.successfulRefunded.toFixed(2), "0.00");
  assert.equal(failedBalances.reservedRefund.toFixed(2), "0.00");
  assert.equal(failedBalances.refundableBalance.toFixed(2), "1000.00");
});

liveTest("multiple partial allocation reaches exact full refund and rejects overflow", async () => {
  const value = await fixture();
  for (const amount of ["250.00", "150.00"]) {
    const refund = await createRefundPayment(prisma, {
      originalPaymentId: value.originalPayment.id, amount, method: "CASH",
      refundReason: "partial success", createdByUserId: value.user.id,
    });
    await completeCashRefund(prisma, { refundId: refund.id, status: "SUCCESS" });
  }
  await createRefundPayment(prisma, {
    originalPaymentId: value.originalPayment.id, amount: "600.00", method: "CASH",
    refundReason: "exact remainder", createdByUserId: value.user.id,
  });
  const balances = calculateRefundBalances(
    await prisma.payment.findMany({ where: { invoiceId: value.invoice.id } }),
  );
  assert.equal(balances.successfulRefunded.toFixed(2), "400.00");
  assert.equal(balances.reservedRefund.toFixed(2), "600.00");
  assert.equal(balances.refundableBalance.toFixed(2), "0.00");
  await assert.rejects(createRefundPayment(prisma, {
    originalPaymentId: value.originalPayment.id, amount: "0.01", method: "CASH",
    refundReason: "overflow", createdByUserId: value.user.id,
  }), { code: "REFUND_AMOUNT_EXCEEDS_BALANCE" });
});

liveTest("concurrent same and opposing completions serialize to one terminal state", async () => {
  for (const statuses of [["SUCCESS", "SUCCESS"], ["FAILED", "FAILED"], ["SUCCESS", "FAILED"]]) {
    const value = await fixture();
    const refund = await createRefundPayment(prisma, {
      originalPaymentId: value.originalPayment.id, amount: "300.00", method: "CASH",
      refundReason: "completion race", createdByUserId: value.user.id,
    });
    const results = await Promise.allSettled(statuses.map((status) =>
      completeCashRefund(prisma, { refundId: refund.id, status })));
    const final = await prisma.payment.findUnique({ where: { id: refund.id } });
    assert.ok(["SUCCESS", "FAILED"].includes(final.status));
    if (statuses[0] === statuses[1]) {
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 2);
      assert.equal(final.status, statuses[0]);
    } else {
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.filter((result) => result.status === "rejected").length, 1);
      assert.equal(results.find((result) => result.status === "rejected").reason.code, "REFUND_TERMINAL_STATUS");
    }
  }
});

liveTest("completion and new refund creation preserve allocation invariant", async () => {
  const value = await fixture();
  const refund = await createRefundPayment(prisma, {
    originalPaymentId: value.originalPayment.id, amount: "600.00", method: "CASH",
    refundReason: "reserved before race", createdByUserId: value.user.id,
  });
  const results = await Promise.allSettled([
    completeCashRefund(prisma, { refundId: refund.id, status: "SUCCESS" }),
    createRefundPayment(prisma, {
      originalPaymentId: value.originalPayment.id, amount: "500.00", method: "CASH",
      refundReason: "must not over allocate", createdByUserId: value.user.id,
    }),
  ]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  assert.equal(results[1].reason.code, "REFUND_AMOUNT_EXCEEDS_BALANCE");
  const balances = calculateRefundBalances(
    await prisma.payment.findMany({ where: { invoiceId: value.invoice.id } }),
  );
  assert.ok(balances.successfulRefunded.plus(balances.reservedRefund).lessThanOrEqualTo("1000.00"));
});

liveTest("FAILED completion race releases reservation without over-allocation", async () => {
  const value = await fixture();
  const refund = await createRefundPayment(prisma, {
    originalPaymentId: value.originalPayment.id, amount: "600.00", method: "CASH",
    refundReason: "failed race", createdByUserId: value.user.id,
  });
  await Promise.allSettled([
    completeCashRefund(prisma, { refundId: refund.id, status: "FAILED" }),
    createRefundPayment(prisma, {
      originalPaymentId: value.originalPayment.id, amount: "700.00", method: "CASH",
      refundReason: "post release allocation", createdByUserId: value.user.id,
    }),
  ]);
  const balances = calculateRefundBalances(
    await prisma.payment.findMany({ where: { invoiceId: value.invoice.id } }),
  );
  assert.ok(balances.successfulRefunded.plus(balances.reservedRefund).lessThanOrEqualTo("1000.00"));
});

liveTest("CASH completion preserves every Booking and Invoice lifecycle state", async () => {
  const bookingStatuses = ["PENDING", "CONFIRMED", "CANCELLED", "NO_SHOW", "CHECKED_IN", "CHECKED_OUT"];
  const invoiceStatuses = ["PENDING", "ACTIVE", "DONE", "CANCELLED"];
  for (let index = 0; index < bookingStatuses.length; index += 1) {
    const value = await fixture();
    const bookingStatus = bookingStatuses[index];
    const invoiceStatus = invoiceStatuses[index % invoiceStatuses.length];
    await prisma.booking.update({ where: { id: value.booking.id }, data: { status: bookingStatus } });
    await prisma.invoice.update({ where: { id: value.invoice.id }, data: { status: invoiceStatus } });
    const refund = await createRefundPayment(prisma, {
      originalPaymentId: value.originalPayment.id, amount: "1.00", method: "CASH",
      refundReason: "lifecycle isolation", createdByUserId: value.user.id,
    });
    assert.equal(refund.expiredAt, null);
    await completeCashRefund(prisma, { refundId: refund.id, status: "SUCCESS" });
    const [booking, invoice] = await Promise.all([
      prisma.booking.findUnique({ where: { id: value.booking.id } }),
      prisma.invoice.findUnique({ where: { id: value.invoice.id } }),
    ]);
    assert.equal(booking.status, bookingStatus);
    assert.equal(invoice.status, invoiceStatus);
  }
});
