import { Router } from "express";
import { auth, requirePermission, requireRoles } from "../middlewares/auth.middleware.js";
import * as shiftController from "../controllers/shift.controller.js";
import { shiftImportUpload } from "../middlewares/shift-upload.middleware.js";

export const staffShiftsRouter = Router();

function globalSchedule(router) {
  router.get(
    "/",
    auth(true),
    requireRoles(["ADMIN", "MANAGER"]),
    shiftController.list,
  );
}

function definitions(router) {
  router.get(
    "/definitions",
    auth(true),
    requirePermission("SHIFT_READ"),
    shiftController.listShift,
  );
}

staffShiftsRouter.get(
  "/me",
  auth(true),
  requirePermission("SHIFT_READ"),
  shiftController.listMine,
);
definitions(staffShiftsRouter);

staffShiftsRouter.post(
  "/import/preview",
  auth(true),
  requirePermission("SHIFT_CREATE"),
  shiftImportUpload,
  shiftController.previewImport,
);

staffShiftsRouter.post(
  "/import/confirm",
  auth(true),
  requirePermission("SHIFT_CREATE"),
  shiftController.confirmImport,
);
globalSchedule(staffShiftsRouter);

staffShiftsRouter.post(
  "/",
  auth(true),
  requirePermission("SHIFT_CREATE"),
  shiftController.create,
);

staffShiftsRouter.delete(
  "/:assignmentId",
  auth(true),
  requirePermission("SHIFT_DELETE"),
  shiftController.remove,
);
