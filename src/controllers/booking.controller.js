import { prisma } from "../config/prisma.js";
import { bad, success } from "../utils/response.js";
import baseLogger from "../utils/logger.js";
import {
  bookingPagination,
  bookingPaginationMeta,
  bookingReadInclude,
  bookingSearchWhere,
  parseBookingId,
  parseBookingStatusFilter,
  presentBooking,
} from "../contracts/booking.contract.js";
import { createAtomicBooking, mapBookingCreationError } from "../services/booking/create.service.js";
import { confirmBooking, mapBookingConfirmationError } from "../services/booking/confirm.service.js";
import {
  checkInBooking,
  checkOutBooking,
  mapBookingCheckInError,
  mapBookingCheckOutError,
} from "../services/booking/stay.service.js";
import { cancelBooking, mapBookingCancellationError } from "../services/booking/cancel.service.js";
import { reassignBookingRoom, mapBookingReassignmentError } from "../services/booking/reassign.service.js";
import { resolveOverdueBookingNoShow, mapBookingNoShowResolutionError } from "../services/booking/no-show.service.js";

const customerLogger = baseLogger.child({ module: "CustomerBookingController" });
const staffLogger = baseLogger.child({ module: "StaffBookingController" });

async function createBooking(req, res, audience, log) {
  try {
    const booking = await createAtomicBooking(prisma, {
      body: req.body,
      actor: req.user,
      audience,
    });
    return success(res, booking, "Booking created successfully", 201);
  } catch (error) {
    const mapped = mapBookingCreationError(error);
    if (mapped.status === 500) {
      log.error(
        { err: error, userId: req.user?.id, roomId: req.body?.roomId },
        audience === "CUSTOMER"
          ? "Customer booking creation failed"
          : "Staff booking creation failed",
      );
    }
    return bad(res, mapped.message, mapped.status);
  }
}

export function createCustomerBooking(req, res) {
  return createBooking(req, res, "CUSTOMER", customerLogger);
}

export function createStaffBooking(req, res) {
  return createBooking(req, res, "STAFF", staffLogger);
}

export async function confirmStaffBooking(req, res) {
  try {
    const booking = await confirmBooking(prisma, req.params.id);
    return success(
      res,
      presentBooking(booking),
      "Booking confirmed successfully",
      200,
    );
  } catch (error) {
    const mapped = mapBookingConfirmationError(error);
    if (mapped.status === 500) {
      staffLogger.error(
        { err: error, userId: req.user?.id, bookingId: req.params?.id },
        "Staff booking confirmation failed",
      );
    }
    return bad(res, mapped.message, mapped.status);
  }
}

export async function checkInStaffBooking(req, res) {
  try {
    const booking = await checkInBooking(prisma, req.params.id);
    return success(res, presentBooking(booking), "Booking checked in successfully", 200);
  } catch (error) {
    const mapped = mapBookingCheckInError(error);
    if (mapped.status === 500) {
      staffLogger.error(
        { err: error, userId: req.user?.id, bookingId: req.params?.id },
        "Staff booking check-in failed",
      );
    }
    return bad(res, mapped.message, mapped.status);
  }
}

export async function checkOutStaffBooking(req, res) {
  try {
    const booking = await checkOutBooking(prisma, req.params.id);
    return success(res, presentBooking(booking), "Booking checked out successfully", 200);
  } catch (error) {
    const mapped = mapBookingCheckOutError(error);
    if (mapped.status === 500) {
      staffLogger.error(
        { err: error, userId: req.user?.id, bookingId: req.params?.id },
        "Staff booking check-out failed",
      );
    }
    return bad(res, mapped.message, mapped.status);
  }
}

async function cancelBookingRequest(req, res, staffCancel, log) {
  try {
    const booking = await cancelBooking(prisma, { bookingId: req.params.id, actorId: req.user.id, body: req.body, staffCancel });
    return success(res, presentBooking(booking), "Booking cancelled successfully", 200);
  } catch (error) {
    const mapped = mapBookingCancellationError(error);
    if (mapped.status === 500) log.error({ err: error, userId: req.user?.id, bookingId: req.params?.id }, `${staffCancel ? "Staff" : "Customer"} booking cancellation failed`);
    return bad(res, mapped.message, mapped.status);
  }
}
export function cancelCustomerBooking(req, res) { return cancelBookingRequest(req, res, false, customerLogger); }
export function cancelStaffBooking(req, res) { return cancelBookingRequest(req, res, true, staffLogger); }

export async function reassignStaffBooking(req, res) {
  try {
    const booking = await reassignBookingRoom(prisma, {
      bookingId: req.params.id,
      body: req.body,
    });
    return success(
      res,
      presentBooking(booking),
      "Booking Room reassigned successfully",
      200,
    );
  } catch (error) {
    const mapped = mapBookingReassignmentError(error);
    if (mapped.status === 500) {
      staffLogger.error(
        {
          err: error,
          userId: req.user?.id,
          bookingId: req.params?.id,
          targetRoomId: req.body?.roomId,
        },
        "Staff booking reassignment failed",
      );
    }
    return bad(res, mapped.message, mapped.status);
  }
}

export async function markStaffBookingNoShow(req, res) {
  try {
    const booking = await resolveOverdueBookingNoShow(prisma, req.params.id);
    staffLogger.info(
      { bookingId: booking.id, outcome: "OVERDUE_TO_NO_SHOW" },
      "Overdue Booking manually resolved",
    );
    return success(res, presentBooking(booking), "Booking marked as no-show", 200);
  } catch (error) {
    const mapped = mapBookingNoShowResolutionError(error);
    if (mapped.status === 500) {
      staffLogger.error(
        { err: error, bookingId: req.params?.id, userId: req.user?.id },
        "Manual overdue Booking resolution failed",
      );
    }
    return bad(res, mapped.message, mapped.status);
  }
}

export async function getCustomerBookingById(req, res) {
  try {
    const id = parseBookingId(req.params.id);
    const customer = await prisma.customer.findUnique({
      where: { userId: Number(req.user.id) },
      select: { id: true },
    });
    if (!customer) return bad(res, "Customer not found", 404);
    const booking = await prisma.booking.findFirst({
      where: { id, customerId: customer.id, status: { not: "NO_SHOW" } },
      include: bookingReadInclude,
    });
    if (!booking) return bad(res, "Booking not found", 404);
    return success(res, presentBooking(booking), "OK", 200);
  } catch (error) {
    if (error?.code === "INVALID_ID") return bad(res, error.message, 400);
    customerLogger.error(
      { err: error, userId: req.user?.id, bookingId: req.params?.id },
      "Get customer booking detail failed",
    );
    return bad(res, "Internal server error", 500);
  }
}

export async function listCustomerBookings(req, res) {
  try {
    const customer = await prisma.customer.findUnique({
      where: { userId: Number(req.user.id) },
      select: { id: true },
    });
    if (!customer) return bad(res, "Customer not found", 404);
    const { page, limit, skip } = bookingPagination(req.query, { maxLimit: 50 });
    const where = {
      customerId: customer.id,
      status: { not: "NO_SHOW" },
      ...bookingSearchWhere(req.query.q, ["bookingCode", "fullName", "phone", "email"]),
    };
    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        include: bookingReadInclude,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take: limit,
      }),
      prisma.booking.count({ where }),
    ]);
    return success(
      res,
      bookings.map(presentBooking),
      "Your bookings",
      200,
      bookingPaginationMeta({ page, limit, total }),
    );
  } catch (error) {
    customerLogger.error(
      { err: error, userId: req.user?.id, query: req.query },
      "Get customer booking list failed",
    );
    return bad(res, "Internal server error", 500);
  }
}

export async function listStaffBookings(req, res) {
  try {
    const { page, limit, skip } = bookingPagination(req.query);
    const status = parseBookingStatusFilter(req.query.status);
    const where = {
      status: status || { not: "NO_SHOW" },
      ...bookingSearchWhere(req.query.q, ["bookingCode", "fullName"]),
    };
    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        include: bookingReadInclude,
        take: limit,
        skip,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      prisma.booking.count({ where }),
    ]);
    return success(
      res,
      bookings.map(presentBooking),
      "OK",
      200,
      bookingPaginationMeta({ page, limit, total }),
    );
  } catch (error) {
    if (error?.code === "INVALID_BOOKING_STATUS_FILTER")
      return bad(res, error.message, 400);
    staffLogger.error(
      { err: error, userId: req.user?.id, page: req.query?.page, limit: req.query?.limit },
      "List staff bookings failed",
    );
    return bad(res, "Có lỗi xảy ra", 500);
  }
}

export async function getStaffBookingById(req, res) {
  try {
    const id = parseBookingId(req.params.id);
    const booking = await prisma.booking.findFirst({
      where: { id, status: { not: "NO_SHOW" } },
      include: bookingReadInclude,
    });
    if (!booking) return bad(res, "Booking not found", 404);
    return success(res, presentBooking(booking), "OK", 200);
  } catch (error) {
    if (error?.code === "INVALID_ID") return bad(res, error.message, 400);
    staffLogger.error(
      { err: error, userId: req.user?.id, bookingId: req.params?.id },
      "Get staff booking failed",
    );
    return bad(res, "Internal server error", 500);
  }
}
