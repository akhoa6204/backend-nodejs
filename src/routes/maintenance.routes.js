import { Router } from "express";
import * as MaintenanceController from "../controllers/maintenance.controller.js";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";
import { handleUploadError, uploadMaintenancePhotos } from "../middlewares/room-type-upload.middleware.js";

/** /api/staff/maintenance: issue reports for rooms and common areas. */
export const maintenanceRouter = Router();
maintenanceRouter.get("/", auth(true), requirePermission("MAINTENANCE_READ"), MaintenanceController.list);
maintenanceRouter.get("/summary", auth(true), requirePermission("MAINTENANCE_READ"), MaintenanceController.summary);
maintenanceRouter.get("/schedules", auth(true), requirePermission("MAINTENANCE_READ"), MaintenanceController.listSchedules);
maintenanceRouter.post("/schedules", auth(true), requirePermission("MAINTENANCE_UPDATE"), MaintenanceController.createSchedule);
maintenanceRouter.patch("/schedules/:id", auth(true), requirePermission("MAINTENANCE_UPDATE"), MaintenanceController.updateSchedule);
maintenanceRouter.post("/", auth(true), requirePermission("MAINTENANCE_CREATE"), MaintenanceController.create);
maintenanceRouter.patch("/:id", auth(true), requirePermission("MAINTENANCE_UPDATE"), MaintenanceController.update);
maintenanceRouter.post("/:id/reopen-room", auth(true), requirePermission("MAINTENANCE_UPDATE"), MaintenanceController.reopenRoom);
maintenanceRouter.post(
  "/:id/photos",
  auth(true),
  requirePermission("MAINTENANCE_CREATE"),
  uploadMaintenancePhotos,
  handleUploadError,
  MaintenanceController.addPhotos,
);
maintenanceRouter.delete("/:id/photos/:photoId", auth(true), requirePermission("MAINTENANCE_UPDATE"), MaintenanceController.removePhoto);
