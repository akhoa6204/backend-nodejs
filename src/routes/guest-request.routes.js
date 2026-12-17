import { Router } from "express";
import * as GuestRequestController from "../controllers/guest-request.controller.js";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";

/** /api/staff/guest-requests: requests guests make during their stay. */
export const guestRequestRouter = Router();
guestRequestRouter.get("/", auth(true), requirePermission("GUEST_REQUEST_READ"), GuestRequestController.list);
guestRequestRouter.post("/", auth(true), requirePermission("GUEST_REQUEST_CREATE"), GuestRequestController.create);
guestRequestRouter.patch("/:id", auth(true), requirePermission("GUEST_REQUEST_UPDATE"), GuestRequestController.update);
