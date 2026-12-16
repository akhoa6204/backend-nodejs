import { BOOKING_STATUSES } from "../constants/booking.constants.js";

export class BookingDomainError extends Error {
  constructor(code, message, status = 400, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = "BookingDomainError";
    this.code = code;
    this.status = status;
  }
}

function positiveId(value, field) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new BookingDomainError("INVALID_ID", `${field} must be a positive integer`);
  }
  return id;
}

export function parseBookingId(value) {
  return positiveId(value, "Booking id");
}

export function parseBookingStatusFilter(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !BOOKING_STATUSES.includes(value)) {
    throw new BookingDomainError(
      "INVALID_BOOKING_STATUS_FILTER",
      "status must be a valid BookingStatus",
    );
  }
  return value;
}

export function bookingSearchWhere(q, fields) {
  const keyword = String(q ?? "").trim();
  if (!keyword) return {};
  return { OR: fields.map((field) => ({ [field]: { contains: keyword } })) };
}

export function bookingPagination(query = {}, { maxLimit = 100 } = {}) {
  const parsedPage = Number.parseInt(query.page ?? "1", 10);
  const parsedLimit = Number.parseInt(query.limit ?? "10", 10);
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const limit = Number.isSafeInteger(parsedLimit) && parsedLimit > 0
    ? Math.min(parsedLimit, maxLimit)
    : 10;
  return { page, limit, skip: (page - 1) * limit };
}

export function bookingPaginationMeta({ page, limit, total }) {
  const totalPages = Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasPrev: page > 1,
    hasNext: page < totalPages,
  };
}
