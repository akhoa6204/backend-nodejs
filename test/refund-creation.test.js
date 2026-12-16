import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { prisma } from "../src/config/prisma.js";
import * as paymentController from "../src/controllers/payment-admin.controller.js";
import { staffPaymentRouter } from "../src/routes/payment.routes.js";
import {
  createRefundPayment,
  RefundDomainError,
} from "../src/services/payment/refund.service.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const original = {
  id: 10,
  invoiceId: 20,
  type: "ROOM_PAYMENT",
  status: "SUCCESS",
  amount: new Prisma.Decimal("1000.00"),
};

function fixture({ existingRefunds = [], originalOverrides = {} } = {}) {
  const source = { ...original, ...originalOverrides };
  const booking = { id: 30, status: "CHECKED_OUT" };
  const invoice = {
    id: 20,
    bookingId: 30,
    status: "DONE",
    paidAmount: new Prisma.Decimal("1000.00"),
    remainingAmount: new Prisma.Decimal(0),
    payments: [source, ...existingRefunds],
  };
  const snapshots = {
    original: structuredClone({ ...source, amount: source.amount.toString() }),
    booking: structuredClone(booking),
    invoice: {
      status: invoice.status,
      paidAmount: invoice.paidAmount.toString(),
      remainingAmount: invoice.remainingAmount.toString(),
    },
  };
  const locks = [];
  const creates = [];
  let nextId = 40;
  const tx = {
    $queryRaw: async (query) => {
      const sql = Array.isArray(query) ? query.join("") : String(query);
      locks.push(sql);
      return [];
    },
    payment: {
      findUnique: async () => ({
        ...source,
        invoice: { ...invoice },
      }),
      create: async ({ data }) => {
        const row = {
          id: nextId++, ...data,
          paidAt: null, createdAt: new Date(), updatedAt: new Date(),
        };
        creates.push(row);
        invoice.payments.push(row);
        return row;
      },
    },
  };
  const client = {
    payment: {
      findUnique: async () => ({ invoiceId: 20, invoice: { bookingId: 30 } }),
    },
    $transaction: async (callback) => callback(tx),
  };
  return { client, invoice, booking, source, snapshots, locks, creates };
}

test("CASH and TRANSFER create normalized PENDING REFUND without lifecycle mutation", async () => {
  for (const method of ["CASH", "TRANSFER"]) {
    const value = fixture();
    const result = await createRefundPayment(value.client, {
      originalPaymentId: 10,
      amount: "250.25",
      method,
      refundReason: "  approved adjustment  ",
      createdByUserId: 7,
    });
    assert.equal(result.type, "REFUND");
    assert.equal(result.status, "PENDING");
    assert.equal(result.amount.toFixed(2), "250.25");
    assert.equal(result.method, method);
    assert.equal(result.originalPaymentId, 10);
    assert.equal(result.invoiceId, 20);
    assert.equal(result.createdByUserId, 7);
    assert.equal(result.refundReason, "approved adjustment");
    assert.equal(result.expiredAt, null);
    assert.deepEqual(
      structuredClone({ ...value.source, amount: value.source.amount.toString() }),
      value.snapshots.original,
    );
    assert.deepEqual(value.booking, value.snapshots.booking);
    assert.deepEqual({
      status: value.invoice.status,
      paidAmount: value.invoice.paidAmount.toString(),
      remainingAmount: value.invoice.remainingAmount.toString(),
    }, value.snapshots.invoice);
  }
});

test("creation locks Booking, Invoice, original Payment, then linked refunds", async () => {
  const value = fixture();
  await createRefundPayment(value.client, {
    originalPaymentId: 10, amount: 1, method: "CASH",
    refundReason: "valid", createdByUserId: 7,
  });
  assert.equal(value.locks.length, 4);
  assert.match(value.locks[0], /Booking/);
  assert.match(value.locks[1], /Invoice/);
  assert.match(value.locks[2], /Payment WHERE id/);
  assert.match(value.locks[3], /original_payment_id/);
});

test("pending and successful partial refunds reserve both balance limits", async () => {
  const existingRefunds = [
    { id: 11, invoiceId: 20, originalPaymentId: 10, type: "REFUND", status: "SUCCESS", amount: new Prisma.Decimal(200) },
    { id: 12, invoiceId: 20, originalPaymentId: 10, type: "REFUND", status: "PENDING", amount: new Prisma.Decimal(300) },
    { id: 13, invoiceId: 20, originalPaymentId: 10, type: "REFUND", status: "FAILED", amount: new Prisma.Decimal(900) },
  ];
  const accepted = fixture({ existingRefunds });
  await createRefundPayment(accepted.client, {
    originalPaymentId: 10, amount: 500, method: "TRANSFER",
    refundReason: "last valid partial", createdByUserId: 7,
  });
  assert.equal(accepted.creates.length, 1);

  const rejected = fixture({ existingRefunds });
  await assert.rejects(
    createRefundPayment(rejected.client, {
      originalPaymentId: 10, amount: "500.01", method: "TRANSFER",
      refundReason: "over", createdByUserId: 7,
    }),
    (error) => error instanceof RefundDomainError
      && error.code === "REFUND_AMOUNT_EXCEEDS_BALANCE",
  );
  assert.equal(rejected.creates.length, 0);
});

test("missing, invalid-state, REFUND original and invalid method are rejected", async () => {
  const missing = fixture();
  missing.client.payment.findUnique = async () => null;
  await assert.rejects(createRefundPayment(missing.client, {
    originalPaymentId: 999, amount: 1, method: "CASH",
    refundReason: "valid", createdByUserId: 7,
  }), (error) => error.code === "ORIGINAL_PAYMENT_NOT_FOUND");

  for (const overrides of [
    { type: "REFUND" }, { status: "PENDING" }, { status: "FAILED" },
  ]) {
    const value = fixture({ originalOverrides: overrides });
    await assert.rejects(createRefundPayment(value.client, {
      originalPaymentId: 10, amount: 1, method: "CASH",
      refundReason: "valid", createdByUserId: 7,
    }), RefundDomainError);
  }
  await assert.rejects(createRefundPayment(fixture().client, {
    originalPaymentId: 10, amount: 1, method: "CARD",
    refundReason: "valid", createdByUserId: 7,
  }), (error) => error.code === "INVALID_REFUND_METHOD");
});

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

test("generic Payment creation rejects REFUND before database access", async () => {
  const res = response();
  await paymentController.create({
    body: { invoiceId: 20, amount: 1, method: "CASH", type: "REFUND" },
    user: { id: 7 },
  }, res);
  assert.equal(res.state.status, 400);
  assert.match(res.state.body.message, /Loại thanh toán không hợp lệ/);
});

test("staff refund route requires JWT and REFUND_CREATE", () => {
  const layer = staffPaymentRouter.stack.find(
    (item) => item.route?.path === "/:paymentId/refunds" && item.route.methods.post,
  );
  assert.ok(layer);
  const handlers = layer.route.stack.map((item) => item.handle);
  assert.equal(handlers[1].requiredPermission, "REFUND_CREATE");
});

test("refund route allows Admin/Manager and denies every other role", async () => {
  const layer = staffPaymentRouter.stack.find(
    (item) => item.route?.path === "/:paymentId/refunds" && item.route.methods.post,
  );
  const handlers = layer.route.stack.map((item) => item.handle);
  const unauthenticated = response();
  await handlers[0]({ headers: {} }, unauthenticated, () => {});
  assert.equal(unauthenticated.state.status, 401);

  for (const roleName of ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING", "USER"]) {
    const res = response();
    let next = false;
    handlers[1]({ user: { roleName } }, res, () => { next = true; });
    assert.equal(next, ["ADMIN", "MANAGER"].includes(roleName), roleName);
    if (!next) assert.equal(res.state.status, 403, roleName);
  }
});

test("OpenAPI exposes only the dedicated safe refund creation contract", () => {
  const operation = swaggerSpec.paths["/api/staff/payments/{paymentId}/refunds"].post;
  assert.ok(operation);
  assert.match(operation.description, /REFUND_CREATE/);
  assert.deepEqual(
    Object.keys(swaggerSpec.components.schemas.RefundCreateRequest.properties),
    ["amount", "method", "reason"],
  );
  assert.equal(
    swaggerSpec.components.schemas.AdminPaymentCreateRequest.properties.type.enum.includes("REFUND"),
    false,
  );
});

test("refund controller uses response helpers and exposes no provider internals", async () => {
  const source = await readFile(
    new URL("../src/controllers/payment-admin.controller.js", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.doesNotMatch(source, /Refund attempt created[\s\S]{0,400}(refundReason|providerTransactionId|webhookReceivedAt)/);
});
