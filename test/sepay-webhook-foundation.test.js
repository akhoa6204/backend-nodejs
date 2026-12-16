import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { webhookRouter } from "../src/routes/webhook.routes.js";
import {
  authenticateSePayWebhook,
  parseSePayJsonBody,
} from "../src/middlewares/sepay-webhook.middleware.js";
import {
  createReceiveSePayWebhook,
  receiveSePayWebhook,
} from "../src/controllers/sepay-webhook.controller.js";
import { readFile } from "node:fs/promises";
import { swaggerSpec } from "../src/docs/swagger.js";

const originalSecret = process.env.SEPAY_WEBHOOK_SECRET;
const originalBankAccount = process.env.SEPAY_BANK_ACCOUNT;

test.after(() => {
  if (originalSecret === undefined) delete process.env.SEPAY_WEBHOOK_SECRET;
  else process.env.SEPAY_WEBHOOK_SECRET = originalSecret;
  if (originalBankAccount === undefined) delete process.env.SEPAY_BANK_ACCOUNT;
  else process.env.SEPAY_BANK_ACCOUNT = originalBankAccount;
});

function response() {
  const state = { status: null, body: null };
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

function invokeAuth(authorization, headers = {}, body) {
  const res = response();
  let nextCalled = false;
  authenticateSePayWebhook(
    {
      body,
      headers: { ...(authorization ? { authorization } : {}), ...headers },
    },
    res,
    () => { nextCalled = true; },
  );
  return { ...res.state, nextCalled };
}

test("SePay route is provider-authenticated and has no customer JWT middleware", () => {
  const route = webhookRouter.stack.find(
    (layer) => layer.route?.path === "/sepay" && layer.route.methods.post,
  );
  assert.ok(route);
  assert.equal(route.route.stack.length, 4);
  assert.equal(route.route.stack[1].handle, authenticateSePayWebhook);
  assert.equal(route.route.stack[2].handle, parseSePayJsonBody);
  assert.equal(route.route.stack[3].handle, receiveSePayWebhook);
  assert.equal(route.route.stack.some((layer) => layer.handle.requiredPermission), false);
});

test("valid provider HMAC is accepted without an API Key", () => {
  process.env.SEPAY_WEBHOOK_SECRET = "hmac-test-secret";
  const body = Buffer.from('{"id":92704,"content":"DH4"}');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `sha256=${createHmac("sha256", process.env.SEPAY_WEBHOOK_SECRET)
    .update(`${timestamp}.`)
    .update(body)
    .digest("hex")}`;

  assert.equal(invokeAuth(null, {
    "x-sepay-signature": signature,
    "x-sepay-timestamp": timestamp,
  }, body).nextCalled, true);
});

test("missing, malformed, invalid, stale, and body-mismatched HMAC is rejected", () => {
  process.env.SEPAY_WEBHOOK_SECRET = "hmac-test-secret";
  const body = Buffer.from('{"id":92704,"content":"DH4"}');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `sha256=${createHmac("sha256", process.env.SEPAY_WEBHOOK_SECRET)
    .update(`${timestamp}.`)
    .update(body)
    .digest("hex")}`;

  assert.equal(invokeAuth(null, {}, body).status, 401);
  assert.equal(invokeAuth(null, {
    "x-sepay-timestamp": timestamp,
  }, body).status, 401);
  assert.equal(invokeAuth(null, {
    "x-sepay-signature": signature,
  }, body).status, 401);
  assert.equal(invokeAuth(null, {
    "x-sepay-signature": signature,
    "x-sepay-timestamp": "not-a-timestamp",
  }, body).status, 401);
  assert.equal(invokeAuth("Apikey provider-test-key", {
    "x-sepay-signature": "sha256=".padEnd(71, "0"),
    "x-sepay-timestamp": timestamp,
  }, body).status, 401);
  assert.equal(invokeAuth(null, {
    "x-sepay-signature": signature,
    "x-sepay-timestamp": String(Number(timestamp) - 301),
  }, body).status, 401);
  assert.equal(invokeAuth(null, {
    "x-sepay-signature": signature,
    "x-sepay-timestamp": timestamp,
  }, Buffer.from('{"id":92704, "content":"DH4"}')).status, 401);
});

test("API Key cannot authenticate alone or downgrade invalid HMAC", () => {
  process.env.SEPAY_WEBHOOK_SECRET = "hmac-test-secret";
  const body = Buffer.from('{"id":92704}');
  const timestamp = String(Math.floor(Date.now() / 1000));

  assert.equal(invokeAuth("Apikey provider-test-key", {}, body).status, 401);
  assert.equal(invokeAuth("Apikey provider-test-key", {
    "x-sepay-signature": "sha256=".padEnd(71, "0"),
    "x-sepay-timestamp": timestamp,
  }, body).status, 401);
});

test("missing or blank server HMAC secret fails closed", () => {
  const body = Buffer.from('{"id":92704}');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = {
    "x-sepay-signature": "sha256=".padEnd(71, "0"),
    "x-sepay-timestamp": timestamp,
  };

  delete process.env.SEPAY_WEBHOOK_SECRET;
  assert.equal(invokeAuth(null, headers, body).status, 503);
  process.env.SEPAY_WEBHOOK_SECRET = "   ";
  assert.equal(invokeAuth(null, headers, body).status, 503);
});

test("route-specific JSON parsing is deterministic and keeps other API parsing untouched", () => {
  const valid = response();
  let nextCalled = false;
  const req = { body: Buffer.from('{"id":1}') };
  parseSePayJsonBody(req, valid, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.deepEqual(req.body, { id: 1 });

  const invalid = response();
  parseSePayJsonBody({ body: Buffer.from("{") }, invalid, () => {});
  assert.equal(invalid.state.status, 400);
});

test("unexpected database failure returns retryable 500 without internal details", async () => {
  process.env.SEPAY_BANK_ACCOUNT = "hotel-account";
  const errors = [];
  const handler = createReceiveSePayWebhook({
    client: {
      payment: { findUnique: async () => { throw new Error("private database detail"); } },
      $transaction: async () => {},
    },
    log: {
      info() {},
      warn() {},
      error(value) { errors.push(value); },
    },
  });
  const res = response();
  await handler({ body: {
    id: 92704,
    accountNumber: "hotel-account",
    code: "DH4",
    content: null,
    description: null,
    transferType: "in",
    transferAmount: 100,
  } }, res);
  assert.equal(res.state.status, 500);
  assert.deepEqual(res.state.body, {
    success: false,
    message: "Internal server error",
  });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].provider, "SEPAY");
  assert.equal(Object.hasOwn(errors[0], "body"), false);
});

test("app mounts the bounded webhook raw parser before global express JSON", async () => {
  const source = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
  assert.ok(source.indexOf("registerWebhookRoutes(app)") < source.indexOf("app.use(express.json())"));
  assert.ok(source.indexOf("app.use(express.json())") < source.indexOf("registerApiRoutes(app)"));
  const aggregatorSource = await readFile(new URL("../src/routes/index.js", import.meta.url), "utf8");
  assert.match(aggregatorSource, /\["\/webhook", webhookRouter\]/);
  const routeSource = await readFile(
    new URL("../src/routes/webhook.routes.js", import.meta.url),
    "utf8",
  );
  assert.match(routeSource, /express\.raw\(\{ type: "application\/json", limit: "64kb" \}\)/);
});

test("authenticated malformed callback is safely acknowledged without reconciliation", async () => {
  const res = response();
  await receiveSePayWebhook({ body: { code: "DH1" } }, res);
  assert.equal(res.state.status, 200);
  assert.deepEqual(res.state.body, { success: true });
});

test("checkout controller delegates direct QR construction without SDK secrets", async () => {
  const source = await readFile(
    new URL("../src/services/payment/initiation.service.js", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /sepay-pg-node|SEPAY_SECRET_KEY|SEPAY_MERCHANT_ID/);
  assert.doesNotMatch(source, /console\.log/);

  const controllerSource = await readFile(
    new URL("../src/services/payment/payment-request.service.js", import.meta.url),
    "utf8",
  );
  assert.match(controllerSource, /buildSePayBankTransferCheckout/);
  assert.doesNotMatch(controllerSource, /SEPAY_|vietqr\.app|qr\.sepay\.vn/);
});

test("webhook logging policy never emits credentials, account number, or raw payload", async () => {
  const controllerSource = await readFile(
    new URL("../src/controllers/sepay-webhook.controller.js", import.meta.url),
    "utf8",
  );
  const loggerSource = await readFile(
    new URL("../src/utils/logger.js", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(controllerSource, /logger\.(?:info|warn|error)\([^)]*req\.body/s);
  assert.doesNotMatch(controllerSource, /accountNumber/);
  const middlewareSource = await readFile(
    new URL("../src/middlewares/sepay-webhook.middleware.js", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(middlewareSource, /logger\.(?:info|warn|error)\([^)]*req\.body/s);
  assert.doesNotMatch(middlewareSource, /SEPAY_WEBHOOK_API_KEY|sepayAuthMethod\s*=\s*"API_KEY"/);
  assert.match(loggerSource, /req\.headers\.authorization/);
  assert.match(loggerSource, /x-sepay-signature/);
  assert.match(loggerSource, /apiKey/);
});

test("OpenAPI documents SePay payload, provider auth, success, and retryable failure", () => {
  const operation = swaggerSpec.paths["/webhook/sepay"].post;
  assert.deepEqual(operation.security, [
    { sepayWebhookSignature: [], sepayWebhookTimestamp: [] },
  ]);
  assert.equal(swaggerSpec.components.securitySchemes.sepayWebhookApiKey, undefined);
  assert.deepEqual(
    swaggerSpec.components.schemas.SePayWebhookPayload.required,
    ["id", "transferType", "transferAmount"],
  );
  assert.ok(operation.responses[200]);
  assert.ok(operation.responses[401]);
  assert.ok(operation.responses[500]);
  assert.ok(operation.responses[503]);
});
