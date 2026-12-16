import { Router } from "express";
import * as GuestController from "../controllers/guest.controller.js";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";

/** /api/staff/guests: guest profiles merged from bookings by phone or email. */
export const guestRouter = Router();
guestRouter.get("/", auth(true), requirePermission("GUEST_READ"), GuestController.list);
guestRouter.get("/summary", auth(true), requirePermission("GUEST_READ"), GuestController.summary);
guestRouter.get("/lookup", auth(true), requirePermission("GUEST_READ"), GuestController.lookup);
guestRouter.get("/export", auth(true), requirePermission("GUEST_READ"), GuestController.exportCsv);
guestRouter.get("/:id", auth(true), requirePermission("GUEST_READ"), GuestController.detail);
guestRouter.post("/", auth(true), requirePermission("GUEST_CREATE"), GuestController.create);
guestRouter.patch("/:id", auth(true), requirePermission("GUEST_UPDATE"), GuestController.update);
