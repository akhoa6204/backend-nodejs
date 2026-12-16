import { Router } from "express";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";
import * as serviceController from "../controllers/extra-service.controller.js";

export const staffExtraServicesRouter = Router();

staffExtraServicesRouter.get(
  "/",
  auth(true),
  requirePermission("EXTRA_SERVICE_READ"),
  serviceController.list,
);

staffExtraServicesRouter.get(
  "/:id",
  auth(true),
  requirePermission("EXTRA_SERVICE_READ"),
  serviceController.getById,
);

staffExtraServicesRouter.post(
  "/",
  auth(true),
  requirePermission("EXTRA_SERVICE_CREATE"),
  serviceController.create,
);

staffExtraServicesRouter.patch(
  "/:id",
  auth(true),
  requirePermission("EXTRA_SERVICE_UPDATE"),
  serviceController.update,
);

staffExtraServicesRouter.delete(
  "/:id",
  auth(true),
  requirePermission("EXTRA_SERVICE_DELETE"),
  serviceController.remove,
);
