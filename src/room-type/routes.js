import { Router } from "express";
import * as AdminController from "./admin-controller.js";
import * as CustomerController from "./public-controller.js";
import { registerRoomTypeReviewRoutes } from "../review/routes.js";
import { auth, requirePermission } from "../middleware/auth.js";
import {
  uploadRoomTypeImages,
  handleUploadError,
} from "./upload.js";

export const roomTypeRoute = Router();
roomTypeRoute.get("/", CustomerController.list);
roomTypeRoute.get("/:id", CustomerController.getById);
roomTypeRoute.get("/:id/availability", CustomerController.getRoomAvailable);
registerRoomTypeReviewRoutes(roomTypeRoute);

export const roomTypeAdminRoute = Router();
export const roomTypeStaffRoute = Router();
roomTypeAdminRoute.get(
  "/",
  auth(true),
  requirePermission("ROOM_TYPE_READ"),
  AdminController.list,
);

roomTypeAdminRoute.post(
  "/",
  auth(true),
  requirePermission("ROOM_TYPE_CREATE"),
  uploadRoomTypeImages,
  handleUploadError,
  AdminController.create,
);

roomTypeAdminRoute.get(
  "/:id",
  auth(true),
  requirePermission("ROOM_TYPE_READ"),
  AdminController.getById,
);

roomTypeAdminRoute.patch(
  "/:id",
  auth(true),
  requirePermission("ROOM_TYPE_UPDATE"),
  uploadRoomTypeImages,
  handleUploadError,
  AdminController.update,
);
roomTypeAdminRoute.delete(
  "/:id",
  auth(true),
  requirePermission("ROOM_TYPE_DELETE"),
  AdminController.remove,
);

roomTypeStaffRoute.get(
  "/",
  auth(true),
  requirePermission("ROOM_TYPE_READ"),
  AdminController.list,
);

roomTypeStaffRoute.get(
  "/:id",
  auth(true),
  requirePermission("ROOM_TYPE_READ"),
  AdminController.getById,
);
