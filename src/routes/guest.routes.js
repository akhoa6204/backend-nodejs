import { Router } from "express";
import * as GuestController from "../controllers/guest.controller.js";
import * as SearchController from "../controllers/search.controller.js";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";

/** /api/staff/guests: guest profiles merged from bookings by phone or email. */
export const guestRouter = Router();
guestRouter.get("/", auth(true), requirePermission("GUEST_READ"), GuestController.list);
guestRouter.get("/summary", auth(true), requirePermission("GUEST_READ"), GuestController.summary);
guestRouter.get("/lookup", auth(true), requirePermission("GUEST_READ"), GuestController.lookup);
guestRouter.get("/export", auth(true), requirePermission("GUEST_READ"), GuestController.exportCsv);
/** VIP flag, tags and front-desk note of the guest behind a booking. */
guestRouter.get("/by-booking/:bookingId", auth(true), requirePermission("GUEST_READ"), SearchController.bookingGuest);
guestRouter.get("/:id", auth(true), requirePermission("GUEST_READ"), GuestController.detail);
guestRouter.post("/", auth(true), requirePermission("GUEST_CREATE"), GuestController.create);
guestRouter.patch("/:id", auth(true), requirePermission("GUEST_UPDATE"), GuestController.update);
