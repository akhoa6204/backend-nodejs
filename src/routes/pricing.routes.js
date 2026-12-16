import { Router } from "express";
import * as PricingController from "../controllers/pricing.controller.js";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";

/** /api/staff/pricing: nightly rate sheet and automatic pricing rules. */
export const pricingRouter = Router();
pricingRouter.get("/calendar", auth(true), requirePermission("PRICING_READ"), PricingController.calendar);
pricingRouter.put("/rates", auth(true), requirePermission("PRICING_UPDATE"), PricingController.saveRates);
pricingRouter.post("/rates/bulk", auth(true), requirePermission("PRICING_UPDATE"), PricingController.bulkRates);
pricingRouter.get("/rules", auth(true), requirePermission("PRICING_READ"), PricingController.listRules);
pricingRouter.post("/rules", auth(true), requirePermission("PRICING_CREATE"), PricingController.createRule);
pricingRouter.patch("/rules/:id", auth(true), requirePermission("PRICING_UPDATE"), PricingController.updateRule);
pricingRouter.delete("/rules/:id", auth(true), requirePermission("PRICING_DELETE"), PricingController.deleteRule);
