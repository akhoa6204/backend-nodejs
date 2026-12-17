import { Router } from "express";
import { auth, requirePermission, requireRoles } from "../middlewares/auth.middleware.js";
import { registerBookingReviewRoutes } from "./review.routes.js";
import {
  getCustomerBookingById,
  getStaffBookingById,
  listCustomerBookings,
  listStaffBookings,
  createCustomerBooking,
  createStaffBooking,
  confirmStaffBooking,
  checkInStaffBooking,
  checkOutStaffBooking,
  cancelCustomerBooking,
  cancelStaffBooking,
  reassignStaffBooking,
  markStaffBookingNoShow,
  previewStaffBookingExtension,
  extendStaffBookingStay,
  getStaffRoomCalendar,
  previewStaffLateCheckOut,
  applyStaffLateCheckOutFee,
} from "../controllers/booking.controller.js";
import * as GuestRequestController from "../controllers/guest-request.controller.js";
import * as InvoicePrintController from "../controllers/invoice-print.controller.js";

export const bookingsRouter = Router();
bookingsRouter.get("/", auth(true), listCustomerBookings);
bookingsRouter.post("/", auth(), createCustomerBooking);
registerBookingReviewRoutes(bookingsRouter);
bookingsRouter.get("/:id", auth(true), getCustomerBookingById);
bookingsRouter.patch("/:id/cancel", auth(true), cancelCustomerBooking);
bookingsRouter.get("/:id/invoice", auth(true), InvoicePrintController.customerBookingInvoice);
bookingsRouter.get("/:id/requests", auth(true), GuestRequestController.listMine);
bookingsRouter.post("/:id/requests", auth(true), GuestRequestController.createMine);
bookingsRouter.patch("/:id/requests/:requestId/cancel", auth(true), GuestRequestController.cancelMine);

export const adminBookingsRouter = Router();
adminBookingsRouter.get("/", auth(true), requirePermission("BOOKING_READ"), listStaffBookings);
adminBookingsRouter.post("/", auth(true), requirePermission("BOOKING_CREATE"), createStaffBooking);
adminBookingsRouter.get("/calendar", auth(true), requirePermission("BOOKING_READ"), getStaffRoomCalendar);
adminBookingsRouter.patch("/:id/confirm", auth(true), requirePermission("BOOKING_UPDATE"), confirmStaffBooking);
adminBookingsRouter.patch("/:id/check-in", auth(true), requirePermission("BOOKING_UPDATE"), checkInStaffBooking);
adminBookingsRouter.patch("/:id/check-out", auth(true), requirePermission("BOOKING_UPDATE"), checkOutStaffBooking);
adminBookingsRouter.get("/:id/extension", auth(true), requirePermission("BOOKING_READ"), previewStaffBookingExtension);
adminBookingsRouter.patch("/:id/extend", auth(true), requirePermission("BOOKING_UPDATE"), extendStaffBookingStay);
adminBookingsRouter.get("/:id/late-checkout", auth(true), requirePermission("BOOKING_READ"), previewStaffLateCheckOut);
adminBookingsRouter.post("/:id/late-checkout", auth(true), requirePermission("BOOKING_UPDATE"), applyStaffLateCheckOutFee);
adminBookingsRouter.patch("/:id/cancel", auth(true), requirePermission("BOOKING_UPDATE"), cancelStaffBooking);
adminBookingsRouter.patch(
  "/:id/no-show",
  auth(true),
  requirePermission("BOOKING_UPDATE"),
  requireRoles(["ADMIN", "MANAGER", "RECEPTIONIST"]),
  markStaffBookingNoShow,
);
adminBookingsRouter.patch("/:id", auth(true), requirePermission("BOOKING_UPDATE"), reassignStaffBooking);
adminBookingsRouter.get("/:id", auth(true), requirePermission("BOOKING_READ"), getStaffBookingById);
