import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { prisma } from "../src/config/prisma.js";
import { getById } from "../src/controllers/invoice-admin.controller.js";
import { PAYMENT_DETAIL_SELECT } from "../src/presenters/payment.presenter.js";

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

test("admin Invoice detail selects and presents only documented Payment fields", async () => {
  const original = prisma.invoice.findUnique;
  let query;
  prisma.invoice.findUnique = async (args) => {
    query = args;
    return {
      id: 9,
      subtotal: new Prisma.Decimal(100),
      discount: new Prisma.Decimal(0),
      tax: new Prisma.Decimal(0),
      paidAmount: new Prisma.Decimal(100),
      items: [],
      payments: [{
        id: 4,
        invoiceId: 9,
        type: "DEPOSIT",
        amount: new Prisma.Decimal(100),
        method: "TRANSFER",
        status: "SUCCESS",
        paidAt: new Date("2026-09-04T00:00:00.000Z"),
        expiredAt: null,
        createdAt: new Date("2026-09-04T00:00:00.000Z"),
        updatedAt: new Date("2026-09-04T00:00:00.000Z"),
        originalPaymentId: null,
        refundReason: null,
      }],
    };
  };

  try {
    const res = response();
    await getById({ params: { id: "9" }, user: { id: 1 } }, res);
    assert.equal(res.state.status, 200);
    assert.strictEqual(query.select.payments.select, PAYMENT_DETAIL_SELECT);
    assert.deepEqual(Object.keys(res.state.body.data.payments[0]), [
      "id", "invoiceId", "type", "amount", "method", "status",
      "paidAt", "expiredAt", "createdAt", "updatedAt",
    ]);
    assert.equal(Object.hasOwn(res.state.body.data.payments[0], "providerEvent"), false);
    assert.equal(Object.hasOwn(res.state.body.data.payments[0], "createdByUserId"), false);
  } finally {
    prisma.invoice.findUnique = original;
  }
});
