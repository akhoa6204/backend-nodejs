import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { glob } from "node:fs/promises";

import {
  success,
  bad,
  webhookAck,
  webhookError,
} from "../src/utils/response.js";
import { list as listRooms } from "../src/controllers/room.controller.js";
import { createReceiveSePayWebhook } from "../src/controllers/sepay-webhook.controller.js";
import { requirePermission } from "../src/middlewares/auth.middleware.js";
import { swaggerSpec } from "../src/docs/swagger.js";

function response() {
  const state = { status: null, body: null };
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

test("normal API helpers preserve the success and error envelopes", () => {
  const ok = response();
  success(ok, { id: 1 }, "Created", 201);
  assert.deepEqual(ok.state, {
    status: 201,
    body: { success: true, message: "Created", data: { id: 1 } },
  });

  const failure = response();
  bad(failure, "Invalid request", 400, { field: "roomTypeId" });
  assert.deepEqual(failure.state, {
    status: 400,
    body: {
      success: false,
      message: "Invalid request",
      details: { field: "roomTypeId" },
    },
  });
});

test("provider webhook helpers preserve their dedicated contracts", () => {
  const acknowledgement = response();
  webhookAck(acknowledgement);
  assert.deepEqual(acknowledgement.state, {
    status: 200,
    body: { success: true },
  });

  const failure = response();
  webhookError(failure);
  assert.deepEqual(failure.state, {
    status: 500,
    body: { success: false, message: "Internal server error" },
  });
});

test("public Room validation uses the standard error envelope", async () => {
  const res = response();
  await listRooms({ query: { roomTypeId: "invalid" } }, res);
  assert.deepEqual(res.state, {
    status: 400,
    body: { success: false, message: "Invalid roomTypeId" },
  });
});

test("RBAC errors remain compatible with the standard envelope", () => {
  const res = response();
  requirePermission("ROOM_CREATE")({ user: { roleName: "CUSTOMER" } }, res, () => {
    assert.fail("unauthorized request reached the controller");
  });
  assert.deepEqual(res.state, {
    status: 403,
    body: { success: false, message: "You do not have permission" },
  });
});

test("SePay acknowledgement remains the exact provider contract", async () => {
  const handler = createReceiveSePayWebhook({
    client: {},
    log: { warn() {}, error() {}, info() {} },
  });
  const res = response();
  await handler({ body: { code: "missing-required-provider-fields" } }, res);
  assert.deepEqual(res.state, {
    status: 200,
    body: { success: true },
  });
});

test("controllers delegate JSON responses to the centralized response layer", async () => {
  for await (const relativePath of glob("src/controllers/**/*.js")) {
    const source = await readFile(relativePath, "utf8");

    assert.doesNotMatch(
      source,
      /\bres\s*\.\s*(?:json|send)\s*\(/,
      `${relativePath} terminates a response directly`,
    );
    assert.doesNotMatch(
      source,
      /\bres\s*\.\s*status\s*\([^)]*\)\s*\.\s*(?:json|send)\s*\(/,
      `${relativePath} terminates a status response directly`,
    );

    if (/-webhook\.controller\.js$/.test(relativePath)) {
      assert.match(
        source,
        /import\s*\{[^}]*\bwebhook(?:Ack|Error)\b[^}]*\}\s*from\s*["'][^"']*utils\/response\.js["']/s,
        `${relativePath} must use centralized provider response helpers`,
      );
    } else {
      assert.match(
        source,
        /import\s*\{[^}]*\b(?:success|bad)\b[^}]*\}\s*from\s*["'][^"']*utils\/response\.js["']/s,
        `${relativePath} must use the standard centralized response helpers`,
      );
    }
  }
});

test("unexpected 500 responses do not expose dynamic error messages", async () => {
  for await (const relativePath of glob("src/**/*.js")) {
    const source = await readFile(relativePath, "utf8");
    assert.doesNotMatch(
      source,
      /bad\s*\(\s*res\s*,\s*(?:error|err|e)\??\.message\s*,\s*500\b/,
      `${relativePath} exposes a raw error message in a 500 response`,
    );
    assert.doesNotMatch(
      source,
      /message\s*:\s*(?:error|err|e)\??\.message[\s\S]{0,80}(?:status\s*\(\s*500|\.status\s*\(\s*500)/,
      `${relativePath} exposes a raw error message in a direct 500 response`,
    );
  }
});

test("OpenAPI common schemas match runtime response envelopes", () => {
  const schemas = swaggerSpec.components.schemas;
  assert.deepEqual(schemas.SuccessResponse.required, ["success", "message", "data"]);
  assert.equal(schemas.SuccessResponse.properties.success.example, true);
  assert.deepEqual(schemas.ErrorResponse.required, ["success", "message"]);
  assert.equal(schemas.ErrorResponse.properties.success.example, false);

  const sePaySuccess = swaggerSpec.paths["/webhook/sepay"].post.responses[200]
    .content["application/json"].schema;
  assert.deepEqual(sePaySuccess.required, ["success"]);
  assert.deepEqual(sePaySuccess.properties.success.enum, [true]);
});
