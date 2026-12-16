import { prisma } from "../../config/prisma.js";
import { bookingReadInclude, presentBooking } from "../../presenters/booking.presenter.js";
import {
  bookingPagination,
  bookingPaginationMeta,
  bookingSearchWhere,
  parseBookingId,
  parseBookingStatusFilter,
} from "../../validators/booking.validator.js";
import { AppError } from "../../utils/app-error.js";

const LIST_ORDER = [{ createdAt: "desc" }, { id: "desc" }];

/** Booking domain errors that are safe to show to the client as 400. */
export function mapBookingReadError(error) {
  if (["INVALID_ID", "INVALID_BOOKING_STATUS_FILTER"].includes(error?.code)) {
    return { status: 400, message: error.message };
  }
  return { status: 500, message: "Internal server error" };
}

async function findCustomerIdOrThrow(userId) {
  const customer = await prisma.customer.findUnique({
    where: { userId: Number(userId) },
    select: { id: true },
  });
  if (!customer) throw new AppError("CUSTOMER_NOT_FOUND", "Customer not found", 404);
  return customer.id;
}

export async function getCustomerBooking(userId, rawBookingId) {
  const id = parseBookingId(rawBookingId);
  const customerId = await findCustomerIdOrThrow(userId);
  const booking = await prisma.booking.findFirst({
    where: { id, customerId, status: { not: "NO_SHOW" } },
    include: bookingReadInclude,
  });
  if (!booking) throw new AppError("BOOKING_NOT_FOUND", "Booking not found", 404);
  return presentBooking(booking);
}

export async function listCustomerBookings(userId, query = {}) {
  const customerId = await findCustomerIdOrThrow(userId);
  const { page, limit, skip } = bookingPagination(query, { maxLimit: 50 });
  const where = {
    customerId,
    status: { not: "NO_SHOW" },
    ...bookingSearchWhere(query.q, ["bookingCode", "fullName", "phone", "email"]),
  };
  const [bookings, total] = await Promise.all([
    prisma.booking.findMany({ where, include: bookingReadInclude, orderBy: LIST_ORDER, skip, take: limit }),
    prisma.booking.count({ where }),
  ]);
  return { items: bookings.map(presentBooking), pagination: bookingPaginationMeta({ page, limit, total }) };
}

export async function listStaffBookings(query = {}) {
  const { page, limit, skip } = bookingPagination(query);
  const status = parseBookingStatusFilter(query.status);
  const where = {
    status: status || { not: "NO_SHOW" },
    ...bookingSearchWhere(query.q, ["bookingCode", "fullName"]),
  };
  const [bookings, total] = await Promise.all([
    prisma.booking.findMany({ where, include: bookingReadInclude, take: limit, skip, orderBy: LIST_ORDER }),
    prisma.booking.count({ where }),
  ]);
  return { items: bookings.map(presentBooking), pagination: bookingPaginationMeta({ page, limit, total }) };
}

export async function getStaffBooking(rawBookingId) {
  const id = parseBookingId(rawBookingId);
  const booking = await prisma.booking.findFirst({
    where: { id, status: { not: "NO_SHOW" } },
    include: bookingReadInclude,
  });
  if (!booking) throw new AppError("BOOKING_NOT_FOUND", "Booking not found", 404);
  return presentBooking(booking);
}
