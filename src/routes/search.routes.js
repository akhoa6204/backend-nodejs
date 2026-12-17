import { Router } from "express";
import * as SearchController from "../controllers/search.controller.js";
import { auth, requireAnyPermission } from "../middlewares/auth.middleware.js";

/** /api/staff/search: one box across bookings, guests, rooms and invoices (sections follow the role). */
export const staffSearchRouter = Router();
staffSearchRouter.get("/", auth(true), requireAnyPermission(["BOOKING_READ", "GUEST_READ", "ROOM_READ", "INVOICE_READ"]), SearchController.search);
