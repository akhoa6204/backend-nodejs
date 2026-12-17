import { Router } from "express";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";
import * as housekeepingController from "../controllers/housekeeping.controller.js";
import * as inspectionController from "../controllers/inspection.controller.js";
import { handleUploadError, uploadInspectionPhotos } from "../middlewares/room-type-upload.middleware.js";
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
houseKeepingRoutes.post("/auto-assign", auth(true), requirePermission("HOUSEKEEPING_TASK_CREATE"), housekeepingController.autoAssign);
// Check-out inspection checklist (minibar, equipment, linen, bathroom, lost items).
houseKeepingRoutes.get("/:id/inspection", auth(true), requirePermission("HOUSEKEEPING_TASK_READ"), inspectionController.get);
houseKeepingRoutes.put("/:id/inspection", auth(true), requirePermission("HOUSEKEEPING_TASK_UPDATE"), inspectionController.save);
houseKeepingRoutes.post("/:id/inspection/charge", auth(true), requirePermission("BOOKING_UPDATE"), inspectionController.charge);
houseKeepingRoutes.patch("/:id/inspection/items/:itemId/waiver", auth(true), requirePermission("BOOKING_UPDATE"), inspectionController.waive);
houseKeepingRoutes.post(
  "/:id/inspection/items/:itemId/photos",
  auth(true),
  requirePermission("HOUSEKEEPING_TASK_UPDATE"),
  uploadInspectionPhotos,
  handleUploadError,
  inspectionController.addPhotos,
);
houseKeepingRoutes.delete("/:id/inspection/items/:itemId/photos/:photoId", auth(true), requirePermission("HOUSEKEEPING_TASK_UPDATE"), inspectionController.removePhoto);
registerSharedRoutes(houseKeepingRoutes);
