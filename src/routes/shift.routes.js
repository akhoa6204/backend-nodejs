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

/** Self-service: register for a shift or swap one with a colleague; managers approve. */
staffShiftsRouter.get("/requests/colleagues", auth(true), requirePermission("SHIFT_READ"), shiftController.listColleagues);
staffShiftsRouter.get("/requests", auth(true), requirePermission("SHIFT_READ"), shiftController.listRequests);
staffShiftsRouter.post("/requests", auth(true), requirePermission("SHIFT_READ"), shiftController.createRequest);
staffShiftsRouter.patch("/requests/:requestId/respond", auth(true), requirePermission("SHIFT_READ"), shiftController.respondRequest);
staffShiftsRouter.patch("/requests/:requestId/cancel", auth(true), requirePermission("SHIFT_READ"), shiftController.cancelRequest);
staffShiftsRouter.patch("/requests/:requestId/review", auth(true), requireRoles(["ADMIN", "MANAGER"]), requirePermission("SHIFT_CREATE"), shiftController.reviewRequest);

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
