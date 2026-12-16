import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { staffRefundRouter } from "../src/routes/payment.routes.js";
import { calculatePaymentAccounting } from "../src/services/invoice.service.js";
import {
  completeCashRefund,
  RefundDomainError,
} from "../src/services/payment/refund.service.js";
import { permissionsForRole } from "../src/constants/permissions.js";
import { swaggerSpec } from "../src/docs/swagger.js";

function fixture(overrides = {}) {
  const booking = { id: 30, status: overrides.bookingStatus ?? "CHECKED_OUT" };
  const invoice = {
    id: 20,
    bookingId: 30,
    status: overrides.invoiceStatus ?? "DONE",
    paidAt: new Date("2026-09-01T00:00:00.000Z"),
    paidAmount: new Prisma.Decimal("1000.00"),
    remainingAmount: new Prisma.Decimal("0.00"),
  };
  const original = {
    id: 10, invoiceId: 20, type: "ROOM_PAYMENT", status: "SUCCESS",
    amount: new Prisma.Decimal("1000.00"),
    ...(overrides.original ?? {}),
  };
  let refund = {
    id: 40, invoiceId: 20, originalPaymentId: 10, type: "REFUND",
    amount: new Prisma.Decimal("300.00"), method: "CASH", status: "PENDING",
    refundReason: "approved", paidAt: null, expiredAt: null,
    createdAt: new Date(), updatedAt: new Date(),
    ...(overrides.refund ?? {}),
  };
  const locks = [];
  const updates = [];
  const tx = {
    $queryRaw: async (query) => { locks.push(query.join("")); return []; },
    payment: {
      findUnique: async () => overrides.missingAfterLock ? null : {
        ...refund,
        originalPayment: overrides.missingOriginal ? null : { ...original },
      },
      update: async ({ data }) => {
        updates.push(data);
        refund = { ...refund, ...data, updatedAt: new Date() };
        return { ...refund };
      },
    },
  };
  const locator = overrides.missing ? null : {
    type: refund.type,
    method: refund.method,
    invoiceId: refund.invoiceId,
    originalPaymentId: refund.originalPaymentId,
    invoice: { bookingId: invoice.bookingId },
  };
  const client = {
    payment: { findUnique: async () => locator },
    $transaction: async (callback) => callback(tx),
  };
  return { client, booking, invoice, original, get refund() { return refund; }, locks, updates };
}

test("PENDING CASH refund completes SUCCESS atomically without lifecycle mutation", async () => {
  for (const invoiceStatus of ["DONE", "CANCELLED"]) {
    for (const bookingStatus of ["CONFIRMED", "CANCELLED", "NO_SHOW", "CHECKED_IN", "CHECKED_OUT"]) {
      const value = fixture({ invoiceStatus, bookingStatus });
      const before = structuredClone({
        booking: value.booking,
        invoice: { ...value.invoice, paidAmount: value.invoice.paidAmount.toString(), remainingAmount: value.invoice.remainingAmount.toString() },
        original: { ...value.original, amount: value.original.amount.toString() },
      });
      const now = new Date("2026-09-03T09:00:00.000Z");
      const result = await completeCashRefund(value.client, { refundId: 40, status: "SUCCESS", now });
      assert.equal(result.status, "SUCCESS");
      assert.equal(result.paidAt, now);
      assert.equal(result.amount.toFixed(2), "300.00");
      assert.deepEqual(value.updates, [{ status: "SUCCESS", paidAt: now }]);
      assert.deepEqual(structuredClone({
        booking: value.booking,
        invoice: { ...value.invoice, paidAmount: value.invoice.paidAmount.toString(), remainingAmount: value.invoice.remainingAmount.toString() },
        original: { ...value.original, amount: value.original.amount.toString() },
      }), before);
    }
  }
});

test("PENDING CASH refund becomes FAILED with null paidAt and releases reservation", async () => {
  const value = fixture();
  const before = calculatePaymentAccounting([value.original, value.refund]);
  const result = await completeCashRefund(value.client, { refundId: 40, status: "FAILED" });
  const after = calculatePaymentAccounting([value.original, result]);
  assert.equal(result.status, "FAILED");
  assert.equal(result.paidAt, null);
  assert.equal(before.reservedRefund.toFixed(2), "300.00");
  assert.equal(after.reservedRefund.toFixed(2), "0.00");
  assert.equal(after.refundedAmount.toFixed(2), "0.00");
  assert.equal(after.netPaid.toFixed(2), "1000.00");
});

test("SUCCESS accounting moves reservation to refunded without changing gross", async () => {
  const value = fixture();
  const result = await completeCashRefund(value.client, { refundId: 40, status: "SUCCESS" });
  const totals = calculatePaymentAccounting([
    value.original,
    { ...result, amount: new Prisma.Decimal("300.00") },
    { type: "REFUND", status: "SUCCESS", amount: new Prisma.Decimal("0.10") },
    { type: "REFUND", status: "PENDING", amount: new Prisma.Decimal("0.20") },
  ]);
  assert.equal(totals.grossCollected.toFixed(2), "1000.00");
  assert.equal(totals.refundedAmount.toFixed(2), "300.10");
  assert.equal(totals.reservedRefund.toFixed(2), "0.20");
  assert.equal(totals.netPaid.toFixed(2), "699.90");
});

test("same terminal status is idempotent and opposite terminal status is rejected", async () => {
  for (const status of ["SUCCESS", "FAILED"]) {
    const same = fixture({ refund: { status, paidAt: status === "SUCCESS" ? new Date() : null } });
    const result = await completeCashRefund(same.client, { refundId: 40, status });
    assert.equal(result.status, status);
    assert.equal(same.updates.length, 0);

    const opposite = status === "SUCCESS" ? "FAILED" : "SUCCESS";
    await assert.rejects(
      completeCashRefund(fixture({ refund: { status } }).client, { refundId: 40, status: opposite }),
      (error) => error instanceof RefundDomainError && error.code === "REFUND_TERMINAL_STATUS",
    );
  }
});

test("completion validates id, status, target, linkage, method, Invoice and original Payment", async () => {
  await assert.rejects(completeCashRefund(fixture().client, { refundId: "bad", status: "SUCCESS" }), { code: "INVALID_ID" });
  await assert.rejects(completeCashRefund(fixture().client, { refundId: 40, status: "PENDING" }), { code: "INVALID_REFUND_STATUS" });
  await assert.rejects(completeCashRefund(fixture({ missing: true }).client, { refundId: 40, status: "SUCCESS" }), { code: "REFUND_NOT_FOUND" });
  await assert.rejects(completeCashRefund(fixture({ refund: { type: "ROOM_PAYMENT" } }).client, { refundId: 40, status: "SUCCESS" }), { code: "INVALID_REFUND_TARGET" });
  await assert.rejects(completeCashRefund(fixture({ refund: { originalPaymentId: null } }).client, { refundId: 40, status: "SUCCESS" }), { code: "REFUND_LINK_REQUIRED" });
  await assert.rejects(completeCashRefund(fixture({ refund: { method: "TRANSFER" } }).client, { refundId: 40, status: "SUCCESS" }), { code: "REFUND_CASH_ONLY" });
  await assert.rejects(completeCashRefund(fixture({ missingOriginal: true }).client, { refundId: 40, status: "SUCCESS" }), { code: "REFUND_LINK_REQUIRED" });
  await assert.rejects(completeCashRefund(fixture({ original: { invoiceId: 99 } }).client, { refundId: 40, status: "SUCCESS" }), { code: "REFUND_INVOICE_MISMATCH" });
  await assert.rejects(completeCashRefund(fixture({ original: { type: "REFUND" } }).client, { refundId: 40, status: "SUCCESS" }), { code: "INVALID_ORIGINAL_PAYMENT_TYPE" });
  await assert.rejects(completeCashRefund(fixture({ original: { status: "FAILED" } }).client, { refundId: 40, status: "SUCCESS" }), { code: "ORIGINAL_PAYMENT_NOT_SUCCESSFUL" });
});

test("completion preserves Booking-Invoice-original-linked-refunds lock order", async () => {
  const value = fixture();
  await completeCashRefund(value.client, { refundId: 40, status: "SUCCESS" });
  assert.equal(value.locks.length, 4);
  assert.match(value.locks[0], /Booking/);
  assert.match(value.locks[1], /Invoice/);
  assert.match(value.locks[2], /Payment WHERE id/);
  assert.match(value.locks[3], /original_payment_id/);
});

test("REFUND_UPDATE is ADMIN/MANAGER-only and route uses the focused permission", () => {
  for (const role of ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING", "USER"])
    assert.equal(permissionsForRole(role).includes("REFUND_UPDATE"), ["ADMIN", "MANAGER"].includes(role));
  const layer = staffRefundRouter.stack.find((item) => item.route?.path === "/:refundId/status");
  assert.ok(layer?.route.methods.patch);
  const handlers = layer.route.stack.map((item) => item.handle);
  assert.equal(handlers[1].requiredPermission, "REFUND_UPDATE");
});

test("OpenAPI and controller preserve the dedicated safe response contract", async () => {
  const operation = swaggerSpec.paths["/api/staff/refunds/{refundId}/status"].patch;
  assert.match(operation.description, /REFUND_UPDATE/);
  assert.match(operation.description, /CASH/);
  assert.deepEqual(swaggerSpec.components.schemas.RefundStatusRequest.properties.status.enum, ["SUCCESS", "FAILED"]);
  const source = await readFile(new URL("../src/controllers/payment-admin.controller.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
});
