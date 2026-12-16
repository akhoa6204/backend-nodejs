import { createHmac, timingSafeEqual } from "node:crypto";
import { bad } from "../utils/response.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({ module: "SePayWebhookAuth" });

function equalSecret(actual, expected) {
  if (typeof actual !== "string" || typeof expected !== "string") {
    return false;
  }

  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);

  return actualBuffer.length === expectedBuffer.length
    && timingSafeEqual(actualBuffer, expectedBuffer);
}

function header(req, name) {
  const value = req.get?.(name) ?? req.headers?.[name.toLowerCase()];
  return typeof value === "string" ? value : "";
}

function authenticateHmac(req, res, next, signature, timestampHeader, secretEnv) {
  const secret = process.env[secretEnv];
  if (typeof secret !== "string" || secret.trim().length === 0) {
    logger.error(
      { provider: "SEPAY", authMethod: "HMAC", outcome: "configuration_missing" },
      "SePay HMAC authentication is not configured",
    );
    return bad(res, "Webhook is not configured", 503);
  }

  if (!Buffer.isBuffer(req.body)) {
    return bad(res, "Invalid webhook body", 400);
  }

  if (!/^\d+$/.test(timestampHeader)) {
    return bad(res, "Unauthorized", 401);
  }

  const timestamp = Number(timestampHeader);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > 300) {
    logger.warn(
      { provider: "SEPAY", authMethod: "HMAC", outcome: "timestamp_rejected" },
      "SePay webhook timestamp rejected",
    );
    return bad(res, "Request expired", 401);
  }

  if (!/^sha256=[a-f0-9]{64}$/i.test(signature)) {
    return bad(res, "Unauthorized", 401);
  }

  const digest = createHmac("sha256", secret)
    .update(`${timestampHeader}.`)
    .update(req.body)
    .digest("hex");
  const expected = `sha256=${digest}`;

  if (!equalSecret(signature.toLowerCase(), expected)) {
    logger.warn(
      { provider: "SEPAY", authMethod: "HMAC", outcome: "authentication_rejected" },
      "SePay webhook HMAC authentication rejected",
    );
    return bad(res, "Unauthorized", 401);
  }

  req.sepayAuthMethod = "HMAC";
  return next();
}

export function createAuthenticateSePayWebhook(secretEnv) {
  return function authenticateConfiguredSePayWebhook(req, res, next) {
    const signature = header(req, "x-sepay-signature");
    const timestamp = header(req, "x-sepay-timestamp");
    return authenticateHmac(req, res, next, signature, timestamp, secretEnv);
  };
}

export const authenticateSePayWebhook = createAuthenticateSePayWebhook("SEPAY_WEBHOOK_SECRET");
export const authenticateSePayRefundWebhook = createAuthenticateSePayWebhook("SEPAY_REFUND_WEBHOOK_SECRET");

export function parseSePayJsonBody(req, res, next) {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    return bad(res, "Invalid webhook JSON", 400);
  }

  try {
    req.body = JSON.parse(req.body.toString("utf8"));
  } catch {
    return bad(res, "Invalid webhook JSON", 400);
  }

  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return bad(res, "Invalid webhook JSON", 400);
  }

  return next();
}
