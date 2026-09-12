import { errorResponse } from "./common.docs.js";

export const webhookSchemas = {
  SePayWebhookPayload: {
    type: "object",
    required: ["id", "transferType", "transferAmount"],
    properties: {
      id: { type: "integer", minimum: 1, description: "Stable SePay transaction identifier used for idempotency." },
      gateway: { type: "string" },
      transactionDate: { type: "string", example: "2026-09-02 22:30:00" },
      accountNumber: { type: "string", description: "Provider bank account field; never logged by this API." },
      subAccount: { type: "string", nullable: true },
      code: { type: "string", nullable: true, example: "DH123" },
      content: { type: "string", example: "DH123 thanh toan" },
      transferType: { type: "string", enum: ["in", "out"] },
      transferAmount: { type: "integer", minimum: 1, description: "Transfer amount in VND." },
      accumulated: { type: "integer" },
      referenceCode: { type: "string" },
      description: { type: "string" },
    },
    additionalProperties: true,
  },
};

export const webhookPaths = {
  "/webhook/sepay": {
    post: {
      tags: ["Provider Webhooks"],
      summary: "Receive a SePay transaction callback",
      description: "Provider callback, not a customer API. Public at the customer JWT layer and authenticated exclusively with HMAC-SHA256 using `X-SePay-Signature`, `X-SePay-Timestamp`, and the exact raw JSON body. Missing server-side HMAC configuration fails closed. Incoming transfers are matched by `DH{paymentId}` and applied atomically.",
      security: [
        { sepayWebhookSignature: [], sepayWebhookTimestamp: [] },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/SePayWebhookPayload" },
          },
        },
      },
      responses: {
        200: {
          description: "Event processed, deduplicated, or safely ignored",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["success"],
                properties: { success: { type: "boolean", enum: [true] } },
              },
            },
          },
        },
        400: errorResponse("Invalid JSON webhook body"),
        401: errorResponse("Invalid or expired provider authentication"),
        500: errorResponse("Unexpected reconciliation failure; SePay may retry"),
        503: errorResponse("Provider authentication is not configured"),
      },
    },
  },
  "/webhook/sepay/refund": {
    post: {
      tags: ["Provider Webhooks"],
      summary: "Receive a SePay outbound refund callback",
      description: "Provider callback for manually initiated outbound TRANSFER refunds. Public at the JWT layer and authenticated exclusively with the dedicated refund HMAC secret. A nonblank `code` must exactly equal `DH{refundPaymentId}`; when code is blank, exactly one standalone token is accepted from `content`. Provider events are internal and atomically transition only an eligible PENDING refund.",
      security: [{ sepayRefundWebhookSignature: [], sepayRefundWebhookTimestamp: [] }],
      requestBody: {
        required: true,
        content: { "application/json": { schema: { $ref: "#/components/schemas/SePayWebhookPayload" } } },
      },
      responses: {
        200: {
          description: "Event processed, deduplicated, or safely ignored",
          content: { "application/json": { schema: { type: "object", required: ["success"], properties: { success: { type: "boolean", enum: [true] } } } } },
        },
        400: errorResponse("Invalid JSON webhook body"),
        401: errorResponse("Invalid or expired provider authentication"),
        500: errorResponse("Unexpected reconciliation failure; SePay may retry"),
        503: errorResponse("Outbound provider authentication is not configured"),
      },
    },
  },
};
