import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { prisma } from "../src/config/prisma.js";
import * as customerController from "../src/controllers/payment.controller.js";
import * as staffController from "../src/controllers/payment-admin.controller.js";
import {
  adminPaymentRouter,
  paymentRouter,
  staffPaymentRouter,
} from "../src/routes/payment.routes.js";
import { PAYMENT_DETAIL_SELECT, presentPayment } from "../src/presenters/payment.presenter.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const payment = {
  id: 43,
  invoiceId: 38,
  type: "DEPOSIT",
  amount: new Prisma.Decimal("10000.00"),
  method: "TRANSFER",
  status: "PENDING",
  paidAt: null,
  expiredAt: new Date("2026-09-03T12:15:00.000Z"),
  createdAt: new Date("2026-09-03T12:00:00.000Z"),
  updatedAt: new Date("2026-09-03T12:00:00.000Z"),
};

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

async function invoke(handler, { id = "43", user = { id: 7 } } = {}) {
  const res = response();
  await handler({ params: { id }, user }, res);
  return res.state;
}

const originals = {};
test.beforeEach(() => {
  originals.findFirst = prisma.payment.findFirst;
  originals.findUnique = prisma.payment.findUnique;
});
test.afterEach(() => {
  prisma.payment.findFirst = originals.findFirst;
  prisma.payment.findUnique = originals.findUnique;
});

test("Payment presenter exposes one safe business contract for customer and staff", () => {
  const result = presentPayment(payment);
  assert.deepEqual(Object.keys(result), [
    "id", "invoiceId", "type", "amount", "method", "status",
    "paidAt", "expiredAt", "createdAt", "updatedAt",
  ]);
  assert.equal(result.amount, 10000);
  assert.equal(Object.hasOwn(result, "providerEvent"), false);
});

test("customer own Payment returns 200 using one ownership-scoped query", async () => {
  let args;
  prisma.payment.findFirst = async (value) => { args = value; return payment; };
  const result = await invoke(customerController.getById);
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.data.id, 43);
  assert.deepEqual(args, {
    where: {
      id: 43,
      invoice: { booking: { customer: { is: { userId: 7 } } } },
    },
    select: PAYMENT_DETAIL_SELECT,
  });
});

test("cross-customer and unknown Payments share the same 404 response", async () => {
  prisma.payment.findFirst = async () => null;
  const crossOwner = await invoke(customerController.getById, { user: { id: 8 } });
  const unknown = await invoke(customerController.getById, { id: "999" });
  for (const result of [crossOwner, unknown]) {
    assert.equal(result.status, 404);
    assert.equal(result.body.message, "Payment not found");
  }
});

test("customer and staff detail reject invalid Payment identifiers", async () => {
  for (const id of ["0", "-1", "1.5", "abc", "NaN"]) {
    assert.equal((await invoke(customerController.getById, { id })).status, 400);
    assert.equal((await invoke(staffController.getById, { id })).status, 400);
  }
});

test("staff PAYMENT_READ detail returns 200 and missing returns 404", async () => {
  prisma.payment.findUnique = async ({ where, select }) => {
    assert.deepEqual(where, { id: 43 });
    assert.strictEqual(select, PAYMENT_DETAIL_SELECT);
    return payment;
  };
  assert.equal((await invoke(staffController.getById)).status, 200);
  prisma.payment.findUnique = async () => null;
  assert.equal((await invoke(staffController.getById)).status, 404);
});

function route(router, method, path) {
  return router.stack.find(
    (layer) => layer.route?.path === path && layer.route.methods[method],
  ).route.stack.map((layer) => layer.handle);
}

async function runMiddleware(middleware, req) {
  const res = response();
  let next = false;
  await middleware(req, res, () => { next = true; });
  return { ...res.state, next };
}

test("customer detail requires authentication and customer role", async () => {
  const handlers = route(paymentRouter, "get", "/:id");
  const unauthenticated = await runMiddleware(handlers[0], { headers: {} });
  assert.equal(unauthenticated.status, 401);
  const staffRole = await runMiddleware(handlers[1], {
    user: { roleName: "RECEPTIONIST" },
  });
  assert.equal(staffRole.status, 403);
  assert.deepEqual(handlers[1].requiredRoles, ["USER"]);
});

test("staff detail requires PAYMENT_READ and admin compatibility detail is absent", async () => {
  for (const router of [staffPaymentRouter]) {
    const handlers = route(router, "get", "/:id");
    assert.equal(handlers[1].requiredPermission, "PAYMENT_READ");
    const denied = await runMiddleware(handlers[1], { user: { roleName: "USER" } });
    assert.equal(denied.status, 403);
    const allowed = await runMiddleware(handlers[1], { user: { roleName: "RECEPTIONIST" } });
    assert.equal(allowed.next, true);
  }
  assert.equal(adminPaymentRouter.stack.some((layer) => layer.route?.methods.get), false);
});

test("Payment detail is read-only and invokes no mutation method", async () => {
  let reads = 0;
  prisma.payment.findFirst = async () => { reads += 1; return payment; };
  prisma.payment.findUnique = async () => { reads += 1; return payment; };
  await invoke(customerController.getById);
  await invoke(staffController.getById);
  assert.equal(reads, 2);
});

test("OpenAPI documents customer and primary staff detail contracts only", () => {
  assert.ok(swaggerSpec.paths["/api/payments/{id}"].get);
  assert.ok(swaggerSpec.paths["/api/staff/payments/{id}"].get);
  assert.equal(swaggerSpec.paths["/api/admin/payments/{id}"].get, undefined);
  const properties = swaggerSpec.components.schemas.Payment.properties;
  assert.equal(properties.providerEvent, undefined);
  assert.ok(properties.createdAt);
  assert.ok(properties.updatedAt);
});

test("Payment controllers retain centralized response helpers and no direct terminators", async () => {
  for (const relative of [
    "../src/controllers/payment.controller.js",
    "../src/controllers/payment-admin.controller.js",
  ]) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.match(source, /utils\/response\.js/);
    assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  }
});
