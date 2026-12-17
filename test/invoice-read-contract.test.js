import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { prisma } from "../src/config/prisma.js";
import * as customerController from "../src/controllers/invoice.controller.js";
import * as adminController from "../src/controllers/invoice-admin.controller.js";
import {
  INVOICE_DETAIL_SELECT,
  INVOICE_ITEM_DETAIL_SELECT,
  INVOICE_PROMOTION_DETAIL_SELECT,
  presentInvoice,
} from "../src/presenters/invoice.presenter.js";
import { PAYMENT_DETAIL_SELECT } from "../src/presenters/payment.presenter.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const money = (value) => new Prisma.Decimal(value);
const now = new Date("2026-09-04T06:00:00.000Z");

function invoice() {
  return {
    id: 12,
    invoiceCode: "INV_TEST",
    bookingId: 21,
    status: "ACTIVE",
    subtotal: money("1000.00"),
    discountAmount: money("100.00"),
    remainingAmount: money("400.00"),
    issuedAt: now,
    paidAt: null,
    tax: money("0.00"),
    paidAmount: money("500.00"),
    createdAt: now,
    updatedAt: now,
    items: [{
      id: 31, type: "FEE", description: "Late checkout", quantity: 1,
      unitPrice: money("1000.00"), totalPrice: money("1000.00"),
      serviceId: 5, promotionId: null, createdAt: now, updatedAt: now,
      service: { name: "must not leak" }, invoice: { id: 12 },
    }],
    invoicePromotions: [{
      id: 41, promotionId: 7, promotionCode: "SAVE10", promotionName: "Saved name",
      discountType: "PERCENTAGE", discountValue: money("10.00"),
      discountAmount: money("100.00"), createdAt: now, updatedAt: now,
      invoice: { id: 12 },
    }],
    payments: [{
      id: 51, invoiceId: 12, originalPaymentId: null, refundReason: null,
      type: "ROOM_PAYMENT", amount: money("500.00"), method: "TRANSFER",
      status: "SUCCESS", paidAt: now, expiredAt: null, createdAt: now, updatedAt: now,
      providerEvent: { providerTransactionId: "secret-provider-id" }, createdByUserId: 9,
    }],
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

const expectedKeys = [
  "id", "invoiceCode", "bookingId", "status", "subtotal", "discountAmount",
  "taxAmount", "serviceChargeAmount", "taxRates", "paidAmount", "remainingAmount", "issuedAt", "paidAt", "createdAt",
  "updatedAt", "items", "promotions", "payments", "invoiceId", "discount", "tax", "total",
];

test("canonical Invoice presenter returns snapshots and excludes raw relations/provider internals", () => {
  const result = presentInvoice(invoice());
  assert.deepEqual(Object.keys(result), expectedKeys);
  assert.equal(result.discountAmount, 100);
  assert.equal(result.discount, result.discountAmount);
  assert.equal(result.tax, result.taxAmount);
  assert.equal(result.invoiceId, result.id);
  assert.equal(result.total, 900);
  assert.deepEqual(Object.keys(result.items[0]), Object.keys(INVOICE_ITEM_DETAIL_SELECT));
  assert.equal(Object.hasOwn(result.items[0], "service"), false);
  assert.deepEqual(Object.keys(result.promotions[0]), Object.keys(INVOICE_PROMOTION_DETAIL_SELECT));
  assert.equal(Object.hasOwn(result.promotions[0], "invoice"), false);
  assert.deepEqual(Object.keys(result.payments[0]), [
    "id", "invoiceId", "type", "amount", "method", "status",
    "paidAt", "expiredAt", "createdAt", "updatedAt",
  ]);
  assert.equal(Object.hasOwn(result.payments[0], "providerEvent"), false);
  assert.equal(Object.hasOwn(result.payments[0], "createdByUserId"), false);
});

test("customer own Invoice uses one ownership-scoped query and canonical projection", async () => {
  const original = prisma.invoice.findFirst;
  let query;
  prisma.invoice.findFirst = async (args) => { query = args; return invoice(); };
  try {
    const res = response();
    await customerController.getById({ params: { id: "12" }, user: { id: 77 } }, res);
    assert.equal(res.state.status, 200);
    assert.deepEqual(Object.keys(res.state.body.data), expectedKeys);
    assert.equal(query.where.id, 12);
    assert.equal(query.where.booking.customer.userId, 77);
    assert.strictEqual(query.select, INVOICE_DETAIL_SELECT);
  } finally {
    prisma.invoice.findFirst = original;
  }
});

test("customer cross-owner and unknown Invoice are indistinguishable 404 responses", async () => {
  const original = prisma.invoice.findFirst;
  prisma.invoice.findFirst = async () => null;
  try {
    for (const id of ["12", "9999"]) {
      const res = response();
      await customerController.getById({ params: { id }, user: { id: 77 } }, res);
      assert.equal(res.state.status, 404);
      assert.equal(res.state.body.message, "Invoice not found");
    }
  } finally {
    prisma.invoice.findFirst = original;
  }
});

test("customer and admin reject malformed Invoice IDs without querying Prisma", async () => {
  const originalFirst = prisma.invoice.findFirst;
  const originalUnique = prisma.invoice.findUnique;
  let calls = 0;
  prisma.invoice.findFirst = async () => { calls += 1; };
  prisma.invoice.findUnique = async () => { calls += 1; };
  try {
    for (const controller of [customerController, adminController]) {
      for (const id of ["abc", "0", "-1", "1.5", "9007199254740992"]) {
        const res = response();
        await controller.getById({ params: { id }, user: { id: 77 } }, res);
        assert.equal(res.state.status, 400);
      }
    }
    assert.equal(calls, 0);
  } finally {
    prisma.invoice.findFirst = originalFirst;
    prisma.invoice.findUnique = originalUnique;
  }
});

test("admin unknown Invoice is 404 and successful detail matches customer structure", async () => {
  const original = prisma.invoice.findUnique;
  let value = null;
  let query;
  prisma.invoice.findUnique = async (args) => { query = args; return value; };
  try {
    const missing = response();
    await adminController.getById({ params: { id: "12" }, user: { id: 1 } }, missing);
    assert.equal(missing.state.status, 404);

    value = invoice();
    const found = response();
    await adminController.getById({ params: { id: "12" }, user: { id: 1 } }, found);
    assert.equal(found.state.status, 200);
    assert.deepEqual(Object.keys(found.state.body.data), expectedKeys);
    assert.strictEqual(query.select, INVOICE_DETAIL_SELECT);
    assert.strictEqual(query.select.payments.select, PAYMENT_DETAIL_SELECT);
  } finally {
    prisma.invoice.findUnique = original;
  }
});

test("Invoice GET controllers do not mutate Invoice and use centralized response helpers", async () => {
  for (const path of [
    "../src/controllers/invoice.controller.js",
    "../src/controllers/invoice-admin.controller.js",
  ]) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.doesNotMatch(source, /res\.(?:json|send)\s*\(/);
  }
  const common = await readFile(new URL("../src/controllers/invoice.controller.js", import.meta.url), "utf8");
  const admin = await readFile(new URL("../src/controllers/invoice-admin.controller.js", import.meta.url), "utf8");
  assert.doesNotMatch(common, /prisma\.invoice\.(?:update|create|delete)/);
  const getSection = admin.slice(admin.indexOf("export async function getById"));
  assert.doesNotMatch(getSection, /prisma\.invoice\.(?:update|create|delete)/);
});

test("Invoice OpenAPI matches canonical runtime fields and Prisma InvoiceItem enum", () => {
  const schema = swaggerSpec.components.schemas.Invoice;
  assert.deepEqual(Object.keys(schema.properties), expectedKeys);
  assert.deepEqual(swaggerSpec.components.schemas.InvoiceItemType.enum, ["ROOM", "SERVICE", "FEE", "TAX"]);
  assert.ok(schema.properties.invoiceId.deprecated);
  assert.ok(schema.properties.discount.deprecated);
  assert.match(swaggerSpec.paths["/api/invoices/{id}"].get.description, /cross-customer.*404/);
});
