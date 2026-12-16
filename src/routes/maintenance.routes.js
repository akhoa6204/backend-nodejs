import { Router } from "express";
import * as MaintenanceController from "../controllers/maintenance.controller.js";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";

/** /api/staff/maintenance: issue reports for rooms and common areas. */
export const maintenanceRouter = Router();
maintenanceRouter.get("/", auth(true), requirePermission("MAINTENANCE_READ"), MaintenanceController.list);
maintenanceRouter.get("/summary", auth(true), requirePermission("MAINTENANCE_READ"), MaintenanceController.summary);
maintenanceRouter.post("/", auth(true), requirePermission("MAINTENANCE_CREATE"), MaintenanceController.create);
maintenanceRouter.patch("/:id", auth(true), requirePermission("MAINTENANCE_UPDATE"), MaintenanceController.update);
maintenanceRouter.post("/:id/reopen-room", auth(true), requirePermission("MAINTENANCE_UPDATE"), MaintenanceController.reopenRoom);
