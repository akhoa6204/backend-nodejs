import express, { Router } from "express";
import { receiveSePayWebhook } from "../controllers/sepay-webhook.controller.js";
import { receiveSePayRefundWebhook } from "../controllers/sepay-refund-webhook.controller.js";
import {
  authenticateSePayRefundWebhook,
  authenticateSePayWebhook,
  parseSePayJsonBody,
} from "../middlewares/sepay-webhook.middleware.js";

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
