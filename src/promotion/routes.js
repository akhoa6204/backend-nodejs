import { Router } from "express";
import { auth, requirePermission } from "../middleware/auth.js";
import * as PromotionController from "./controller.js";

export const adminPromotionsRouter = Router();
export const staffPromotionsRouter = Router();

staffPromotionsRouter.get(
  "/",
  auth(true),
  requirePermission("PROMOTION_READ"),
  PromotionController.list,
);
staffPromotionsRouter.get(
  "/:id",
  auth(true),
  requirePermission("PROMOTION_READ"),
  PromotionController.getById,
);
adminPromotionsRouter.get(
  "/",
  auth(true),
  requirePermission("PROMOTION_READ"),
  PromotionController.list,
);
adminPromotionsRouter.get(
  "/:id",
  auth(true),
  requirePermission("PROMOTION_READ"),
  PromotionController.getById,
);
adminPromotionsRouter.post(
  "/",
  auth(true),
  requirePermission("PROMOTION_CREATE"),
  PromotionController.create,
);
adminPromotionsRouter.patch(
  "/:id",
  auth(true),
  requirePermission("PROMOTION_UPDATE"),
  PromotionController.update,
);
adminPromotionsRouter.delete(
  "/:id",
  auth(true),
  requirePermission("PROMOTION_DELETE"),
  PromotionController.remove,
);
