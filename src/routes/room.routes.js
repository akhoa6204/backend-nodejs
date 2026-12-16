import { Router } from "express";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";
import * as AdminRoomsController from "../controllers/room-admin.controller.js";
import * as RoomsController from "../controllers/room.controller.js";

export const adminRoomsRouter = Router();
export const staffRoomsRouter = Router();
export const roomsRouter = Router();

adminRoomsRouter.post(
  "/",
  auth(true),
  requirePermission("ROOM_CREATE"),
  AdminRoomsController.create,
);

adminRoomsRouter.get(
  "/",
  auth(true),
  requirePermission("ROOM_READ"),
  AdminRoomsController.list,
);

adminRoomsRouter.get(
  "/:id",
  auth(true),
  requirePermission("ROOM_READ"),
  AdminRoomsController.getById,
);

adminRoomsRouter.patch(
  "/:id/status",
  auth(true),
  requirePermission("ROOM_UPDATE"),
  AdminRoomsController.updateStatus,
);

adminRoomsRouter.patch(
  "/:id",
  auth(true),
  requirePermission("ROOM_UPDATE"),
  AdminRoomsController.update,
);

adminRoomsRouter.delete(
  "/:id",
  auth(true),
  requirePermission("ROOM_DELETE"),
  AdminRoomsController.remove,
);

staffRoomsRouter.get(
  "/",
  auth(true),
  requirePermission("ROOM_READ"),
  AdminRoomsController.list,
);

staffRoomsRouter.get(
  "/:id",
  auth(true),
  requirePermission("ROOM_READ"),
  AdminRoomsController.getById,
);

staffRoomsRouter.patch(
  "/:id/status",
  auth(true),
  requirePermission("ROOM_UPDATE"),
  AdminRoomsController.updateStatus,
);

roomsRouter.get("/", RoomsController.list);
roomsRouter.get("/:id", RoomsController.getById);
roomsRouter.post("/quote", auth(false), RoomsController.quote);
