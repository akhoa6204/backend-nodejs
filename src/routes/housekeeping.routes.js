import { Router } from "express";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";
import * as housekeepingController from "../controllers/housekeeping.controller.js";
export const houseKeepingRoutes = Router();

function registerSharedRoutes(router) {
  router.get(
    "/",
    auth(true),
    requirePermission("HOUSEKEEPING_TASK_READ"),
    housekeepingController.list,
  );

  router.get(
    "/:id",
    auth(true),
    requirePermission("HOUSEKEEPING_TASK_READ"),
    housekeepingController.getById,
  );

  router.patch(
    "/:id",
    auth(true),
    requirePermission("HOUSEKEEPING_TASK_UPDATE"),
    housekeepingController.update,
  );

  router.post(
    "/",
    auth(true),
    requirePermission("HOUSEKEEPING_TASK_CREATE"),
    housekeepingController.create,
  );
}

houseKeepingRoutes.get(
  "/me",
  auth(true),
  requirePermission("HOUSEKEEPING_TASK_READ"),
  housekeepingController.listMine,
);
registerSharedRoutes(houseKeepingRoutes);
