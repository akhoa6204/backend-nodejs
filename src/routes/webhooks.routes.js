import express, { Router } from "express";
import { receiveSePayWebhook } from "../controllers/webhook/sepay.controller.js";
import { receiveSePayRefundWebhook } from "../controllers/webhook/sepayRefund.controller.js";
import {
  authenticateSePayRefundWebhook,
  authenticateSePayWebhook,
  parseSePayJsonBody,
} from "../middleware/sepayWebhookAuth.js";

export const webhookRouter = Router();

webhookRouter.post(
  "/sepay",
  express.raw({ type: "application/json", limit: "64kb" }),
  authenticateSePayWebhook,
  parseSePayJsonBody,
  receiveSePayWebhook,
);

webhookRouter.post(
  "/sepay/refund",
  express.raw({ type: "application/json", limit: "64kb" }),
  authenticateSePayRefundWebhook,
  parseSePayJsonBody,
  receiveSePayRefundWebhook,
);
