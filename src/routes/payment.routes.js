import { Router } from "express";
import { auth, requirePermission, requireRole } from "../middlewares/auth.middleware.js";
import * as AdminPaymentController from "../controllers/payment-admin.controller.js";
import * as paymentController from "../controllers/payment.controller.js";

export const adminPaymentRouter = Router();
export const staffPaymentRouter = Router();
export const staffRefundRouter = Router();
export const paymentRouter = Router();
staffRefundRouter.patch(
  "/:refundId/status",
  auth(true),
  requirePermission("REFUND_UPDATE"),
  AdminPaymentController.updateRefundStatus,
);
staffPaymentRouter.post(
  "/:paymentId/refunds",
  auth(true),
  requirePermission("REFUND_CREATE"),
  AdminPaymentController.createRefund,
);
staffPaymentRouter.get(
  "/:id",
  auth(true),
  requirePermission("PAYMENT_READ"),
  AdminPaymentController.getById,
);
adminPaymentRouter.post(
  "/",
  auth(true),
  requirePermission("PAYMENT_CREATE"),
  AdminPaymentController.create,
);

adminPaymentRouter.patch(
  "/:id",
  auth(true),
  requirePermission("PAYMENT_UPDATE"),
  AdminPaymentController.updateStatus,
);

paymentRouter.post("/", auth(), paymentController.create);
paymentRouter.get(
  "/:id",
  auth(true),
  requireRole("USER"),
  paymentController.getById,
);
paymentRouter.post(
  "/:id/checkout-link",
  auth(),
  paymentController.createCheckoutLink,
);

