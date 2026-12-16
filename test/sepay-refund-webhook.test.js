import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Prisma } from "@prisma/client";
import { parseSePayRefundWebhook, SePayPayloadError } from "../src/integrations/sepay.js";
import { reconcileSePayRefund } from "../src/services/payment/refund.service.js";
import { authenticateSePayRefundWebhook } from "../src/middlewares/sepay-webhook.middleware.js";
import { webhookRouter } from "../src/routes/webhook.routes.js";
import { receiveSePayRefundWebhook } from "../src/controllers/sepay-refund-webhook.controller.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const payload = (overrides = {}) => ({
  id: 29454, transferType: "out", transferAmount: 10000,
  accountNumber: "source-account", code: "", content: "DH40", description: "ignored DH99",
  ...overrides,
});

function code(fn, expected) {
  assert.throws(fn, (error) => error instanceof SePayPayloadError && error.code === expected);
}

test("ProviderEvent schema is minimal, payment-unique, compound-unique and restrictive", async () => {
  const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  assert.match(schema, /model ProviderEvent[\s\S]*paymentId\s+Int\s+@unique[\s\S]*onDelete: Restrict/);
  assert.match(schema, /@@unique\(\[provider, accountScope, direction, providerTransactionId\]/);
  assert.doesNotMatch(schema.match(/model ProviderEvent[\s\S]*?\n}/)?.[0] ?? "", /accountNumber|rawBody|signature|content|description|referenceCode/);
});

test("outbound parser accepts exact code or one standalone content token", () => {
  assert.equal(parseSePayRefundWebhook(payload({ code: "DH40", content: "ignored" })).paymentId, 40);
  const parsed = parseSePayRefundWebhook(payload());
  assert.equal(parsed.paymentId, 40);
  assert.equal(parsed.direction, "out");
  assert.equal(parsed.amount, "10000");
});

test("outbound parser rejects mismatches, ambiguity, leading zero, embedding and description fallback", () => {
  code(() => parseSePayRefundWebhook(payload({ code: "DH41 extra" })), "MALFORMED_REFUND_REFERENCE");
  code(() => parseSePayRefundWebhook(payload({ content: "DH40 DH40" })), "AMBIGUOUS_REFUND_REFERENCE");
  code(() => parseSePayRefundWebhook(payload({ content: "DH40 DH41" })), "AMBIGUOUS_REFUND_REFERENCE");
  for (const content of ["DH040", "DH0", "xDH40", "DH40x", "none"]) {
    code(() => parseSePayRefundWebhook(payload({ content, description: "DH40" })), "MALFORMED_REFUND_REFERENCE");
  }
  code(() => parseSePayRefundWebhook(payload({ transferType: "in" })), "UNSUPPORTED_TRANSFER_TYPE");
});

test("outbound secret is independent and fails closed", () => {
  const oldIn = process.env.SEPAY_WEBHOOK_SECRET;
  const oldOut = process.env.SEPAY_REFUND_WEBHOOK_SECRET;
  process.env.SEPAY_WEBHOOK_SECRET = "inbound-only";
  process.env.SEPAY_REFUND_WEBHOOK_SECRET = "outbound-only";
  const body = Buffer.from(JSON.stringify(payload()));
  const timestamp = String(Math.floor(Date.now() / 1000));
  const invoke = (secret) => {
    const res = { statusCode: null, status(value) { this.statusCode = value; return this; }, json() { return this; } };
    let accepted = false;
    const signature = `sha256=${createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex")}`;
    authenticateSePayRefundWebhook({ body, headers: { "x-sepay-signature": signature, "x-sepay-timestamp": timestamp } }, res, () => { accepted = true; });
    return { accepted, status: res.statusCode };
  };
  assert.equal(invoke("outbound-only").accepted, true);
  assert.equal(invoke("inbound-only").status, 401);
  delete process.env.SEPAY_REFUND_WEBHOOK_SECRET;
  assert.equal(invoke("outbound-only").status, 503);
  if (oldIn === undefined) delete process.env.SEPAY_WEBHOOK_SECRET; else process.env.SEPAY_WEBHOOK_SECRET = oldIn;
  if (oldOut === undefined) delete process.env.SEPAY_REFUND_WEBHOOK_SECRET; else process.env.SEPAY_REFUND_WEBHOOK_SECRET = oldOut;
});

test("outbound route is raw-body, provider-authenticated, JWT-free and documented", () => {
  const route = webhookRouter.stack.find((layer) => layer.route?.path === "/sepay/refund");
  assert.ok(route?.route?.methods?.post);
  assert.equal(route.route.stack.length, 4);
  assert.equal(route.route.stack[1].handle, authenticateSePayRefundWebhook);
  assert.equal(route.route.stack[3].handle, receiveSePayRefundWebhook);
  assert.equal(route.route.stack.some((layer) => layer.handle.requiredPermission), false);
  const operation = swaggerSpec.paths["/webhook/sepay/refund"].post;
  assert.deepEqual(operation.security, [{ sepayRefundWebhookSignature: [], sepayRefundWebhookTimestamp: [] }]);
  assert.equal(operation.responses[200].content["application/json"].schema.properties.success.enum[0], true);
});

test("outbound controller source uses centralized response helpers and sanitized logging", async () => {
  const source = await readFile(new URL("../src/controllers/sepay-refund-webhook.controller.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /res\.(?:json|send)|res\.status\([^)]*\)\.json/);
  assert.match(source, /webhookAck\(res\)/);
  assert.doesNotMatch(source, /accountNumber|\.content|description|signature|secret|rawBody/);
});

function fixture({ status = "PENDING", method = "TRANSFER", amount = "10000", existingEvent = null } = {}) {
  const calls = [];
  const booking = { id: 3, status: "CHECKED_OUT" };
  const invoice = { id: 9, bookingId: 3, status: "DONE", paidAt: new Date("2026-09-01Z"), paidAmount: new Prisma.Decimal(20000), remainingAmount: new Prisma.Decimal(0) };
  const original = { id: 10, invoiceId: 9, type: "ROOM_PAYMENT", status: "SUCCESS" };
  const refund = { id: 40, invoiceId: 9, originalPaymentId: 10, type: "REFUND", method, status, amount: new Prisma.Decimal(amount), paidAt: null, invoice, originalPayment: original, providerEvent: null };
  let providerEvent = existingEvent;
  const providerApi = {
    findUnique: async ({ where }) => where.paymentId !== undefined
      ? (providerEvent?.paymentId === where.paymentId ? providerEvent : null)
      : providerEvent,
    create: async ({ data }) => { providerEvent = { id: 70, ...data }; calls.push(["event.create", data]); return providerEvent; },
  };
  const tx = {
    $queryRaw: async (strings) => { calls.push(["lock", strings.join("?").replace(/\s+/g, " ").trim()]); return []; },
    providerEvent: providerApi,
    payment: {
      findUnique: async ({ where }) => where.id === 40 ? refund : null,
      update: async ({ data }) => { Object.assign(refund, data); calls.push(["refund.update", data]); return refund; },
    },
  };
  const client = {
    payment: { findUnique: async ({ where }) => where.id === 40 ? { invoiceId: 9, originalPaymentId: 10, invoice: { bookingId: 3 } } : null },
    providerEvent: providerApi,
    $transaction: async (fn) => fn(tx),
  };
  return { client, calls, refund, invoice, booking, getEvent: () => providerEvent };
}

const event = (overrides = {}) => ({ paymentId: 40, providerTransactionId: "29454", amount: "10000", direction: "out", accountNumber: "source-account", ...overrides });

test("PENDING TRANSFER refund is atomically completed without lifecycle/accounting cache mutation", async () => {
  const f = fixture();
  const before = { booking: f.booking.status, invoice: f.invoice.status, paidAt: f.invoice.paidAt, paid: f.invoice.paidAmount.toString(), remaining: f.invoice.remainingAmount.toString() };
  const result = await reconcileSePayRefund(f.client, event(), { expectedSourceAccount: "source-account", accountScope: "PRIMARY_REFUND", now: new Date("2026-09-03T10:00:00Z") });
  assert.equal(result.outcome, "PROCESSED");
  assert.equal(f.refund.status, "SUCCESS");
  assert.equal(f.refund.refundProcessingStatus, "COMPLETED");
  assert.equal(f.refund.refundClaimedUntil, null);
  assert.equal(f.refund.refundNextAttemptAt, null);
  assert.equal(f.getEvent().direction, "OUT");
  assert.deepEqual(before, { booking: f.booking.status, invoice: f.invoice.status, paidAt: f.invoice.paidAt, paid: f.invoice.paidAmount.toString(), remaining: f.invoice.remainingAmount.toString() });
  assert.deepEqual(f.calls.filter(([name]) => name === "lock").map(([, sql]) => sql.slice(0, 22)), ["SELECT id FROM Booking", "SELECT id FROM Invoice", "SELECT id FROM Payment", "SELECT id FROM Payment"]);
});

test("outbound duplicate/conflict and eligibility failures never mutate refund", async () => {
  const duplicate = fixture({ status: "SUCCESS", existingEvent: { id: 70, paymentId: 40 } });
  assert.equal((await reconcileSePayRefund(duplicate.client, event(), { expectedSourceAccount: "source-account", accountScope: "PRIMARY_REFUND" })).outcome, "DUPLICATE");
  for (const [options, override, reason] of [
    [{ method: "CASH" }, {}, "REFUND_TRANSFER_ONLY"],
    [{ status: "FAILED" }, {}, "REFUND_FAILED"],
    [{ amount: "9999" }, {}, "AMOUNT_MISMATCH"],
  ]) {
    const f = fixture(options);
    const result = await reconcileSePayRefund(f.client, event(override), { expectedSourceAccount: "source-account", accountScope: "PRIMARY_REFUND" });
    assert.equal(result.reason, reason);
    assert.equal(f.calls.some(([name]) => name === "refund.update"), false);
  }
  const mismatch = fixture();
  assert.equal((await reconcileSePayRefund(mismatch.client, event({ accountNumber: "wrong" }), { expectedSourceAccount: "source-account", accountScope: "PRIMARY_REFUND" })).reason, "SOURCE_ACCOUNT_MISMATCH");
});
