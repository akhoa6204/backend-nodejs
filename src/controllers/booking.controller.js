import { prisma } from "../config/prisma.js";
import { presentBooking } from "../presenters/booking.presenter.js";
import { cancelBooking, mapBookingCancellationError } from "../services/booking/cancel.service.js";
import { dispatchBookingEmail } from "../services/guest-email.service.js";
import { confirmBooking, mapBookingConfirmationError } from "../services/booking/confirm.service.js";
import { createAtomicBooking, mapBookingCreationError } from "../services/booking/create.service.js";
import { mapBookingNoShowResolutionError, resolveOverdueBookingNoShow } from "../services/booking/no-show.service.js";
import * as bookingReads from "../services/booking/read.service.js";
import { mapBookingReassignmentError, reassignBookingRoom } from "../services/booking/reassign.service.js";
import { getRoomCalendar, mapRoomCalendarError } from "../services/booking/calendar.service.js";
import { extendStay, mapStayExtensionError, previewStayExtension } from "../services/booking/extend.service.js";
import {
  checkInBooking,
  checkOutBooking,
  mapBookingCheckInError,
  mapBookingCheckOutError,
  applyLateCheckOutFee,
  mapLateCheckOutError,
  previewLateCheckOut,
} from "../services/booking/stay.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import baseLogger from "../utils/logger.js";
import { success } from "../utils/response.js";

const logger = baseLogger.child({ module: "BookingController" });

// ---- Create -----------------------------------------------------------------

const createFor = (audience, name) => asyncHandler(async (req, res) => {
  const booking = await createAtomicBooking(prisma, { body: req.body, actor: req.user, audience });
  return success(res, booking, "Booking created successfully", 201);
}, { mapError: mapBookingCreationError, name });

export const createCustomerBooking = createFor("CUSTOMER", "createCustomerBooking");
export const createStaffBooking = createFor("STAFF", "createStaffBooking");

// ---- Lifecycle (staff) --------------------------------------------------------

export const confirmStaffBooking = asyncHandler(async function confirmStaffBooking(req, res) {
  const booking = await confirmBooking(prisma, req.params.id);
  return success(res, presentBooking(booking), "Booking confirmed successfully", 200);
}, { mapError: mapBookingConfirmationError });

export const checkInStaffBooking = asyncHandler(async function checkInStaffBooking(req, res) {
  const booking = await checkInBooking(prisma, req.params.id);
  return success(res, presentBooking(booking), "Booking checked in successfully", 200);
}, { mapError: mapBookingCheckInError });

export const checkOutStaffBooking = asyncHandler(async function checkOutStaffBooking(req, res) {
  const booking = await checkOutBooking(prisma, req.params.id);
  return success(res, presentBooking(booking), "Booking checked out successfully", 200);
}, { mapError: mapBookingCheckOutError });

const cancelAs = (staffCancel, name) => asyncHandler(async (req, res) => {
  const booking = await cancelBooking(prisma, {
    bookingId: req.params.id, actorId: req.user.id, body: req.body, staffCancel,
  });
  void dispatchBookingEmail("CANCELLATION", booking.id);
  return success(res, presentBooking(booking), "Booking cancelled successfully", 200);
}, { mapError: mapBookingCancellationError, name });

export const cancelCustomerBooking = cancelAs(false, "cancelCustomerBooking");
export const cancelStaffBooking = cancelAs(true, "cancelStaffBooking");

export const reassignStaffBooking = asyncHandler(async function reassignStaffBooking(req, res) {
  const booking = await reassignBookingRoom(prisma, { bookingId: req.params.id, body: req.body });
  return success(res, presentBooking(booking), "Booking Room reassigned successfully", 200);
}, { mapError: mapBookingReassignmentError });

export const getStaffRoomCalendar = asyncHandler(async function getStaffRoomCalendar(req, res) {
  return success(res, await getRoomCalendar(prisma, req.query), "OK", 200);
}, { mapError: mapRoomCalendarError });

export const previewStaffBookingExtension = asyncHandler(async function previewStaffBookingExtension(req, res) {
  const preview = await previewStayExtension(prisma, { bookingId: req.params.id, checkOut: req.query.checkOut });
  return success(res, preview, "OK", 200);
}, { mapError: mapStayExtensionError });

export const extendStaffBookingStay = asyncHandler(async function extendStaffBookingStay(req, res) {
  const booking = await extendStay(prisma, { bookingId: req.params.id, body: req.body });
  return success(res, presentBooking(booking), "Stay extended successfully", 200);
}, { mapError: mapStayExtensionError });

export const previewStaffLateCheckOut = asyncHandler(async function previewStaffLateCheckOut(req, res) {
  return success(res, await previewLateCheckOut(prisma, req.params.id), "OK", 200);
}, { mapError: mapLateCheckOutError });

export const applyStaffLateCheckOutFee = asyncHandler(async function applyStaffLateCheckOutFee(req, res) {
  return success(res, await applyLateCheckOutFee(prisma, req.params.id), "Late check-out fee added", 200);
}, { mapError: mapLateCheckOutError });

export const markStaffBookingNoShow = asyncHandler(async function markStaffBookingNoShow(req, res) {
  const booking = await resolveOverdueBookingNoShow(prisma, req.params.id, { actorId: req.user?.id ?? null });
  logger.info({ bookingId: booking.id, outcome: "OVERDUE_TO_NO_SHOW" }, "Overdue Booking manually resolved");
  return success(res, presentBooking(booking), "Booking marked as no-show", 200);
}, { mapError: mapBookingNoShowResolutionError });

// ---- Reads --------------------------------------------------------------------

const readOptions = { mapError: bookingReads.mapBookingReadError };

export const getCustomerBookingById = asyncHandler(async function getCustomerBookingById(req, res) {
  const booking = await bookingReads.getCustomerBooking(req.user.id, req.params.id);
  return success(res, booking, "OK", 200);
}, readOptions);

export const listCustomerBookings = asyncHandler(async function listCustomerBookings(req, res) {
  const { items, pagination } = await bookingReads.listCustomerBookings(req.user.id, req.query);
  return success(res, items, "Your bookings", 200, pagination);
}, readOptions);

export const listStaffBookings = asyncHandler(async function listStaffBookings(req, res) {
  const { items, pagination } = await bookingReads.listStaffBookings(req.query);
  return success(res, items, "OK", 200, pagination);
}, readOptions);

export const getStaffBookingById = asyncHandler(async function getStaffBookingById(req, res) {
  return success(res, await bookingReads.getStaffBooking(req.params.id), "OK", 200);
}, readOptions);
