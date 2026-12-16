import { Prisma } from "@prisma/client";
import {
  calculateInvoiceTotals,
  getSuccessfulPaidAmountByTypes,
  toMoney,
} from "../services/invoice.service.js";
import { normalizeRole } from "../constants/permissions.js";

export const BOOKING_STATUSES = Object.freeze([
  "PENDING", "CONFIRMED", "CANCELLED", "CHECKED_IN", "CHECKED_OUT", "NO_SHOW", "OVERDUE",
]);
export const BLOCKING_BOOKING_STATUSES = Object.freeze([
  "PENDING",
  "CONFIRMED",
  "OVERDUE",
  "CHECKED_IN",
]);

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

function normalizeLocalTime(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString().slice(11, 19);
  return String(value).slice(0, 8);
}

function shortUser(record, roleName) {
  if (!record?.user) return null;
  return {
    id: record.user.id,
    fullName: record.user.fullName,
    email: record.user.email,
    phone: record.user.phone,
    roleName,
    active: record.user.isActive,
  };
}

function roomTypeResponse(roomType) {
  return {
    id: roomType.id,
    name: roomType.name,
    description: roomType.description,
    capacity: String(roomType.capacity),
    basePrice: Number(roomType.basePrice),
    roomTypeImages: (roomType.images || []).map((image) => ({
      id: image.id,
      url: image.url,
      publicId: image.publicId ?? null,
      alt: image.alt ?? null,
      thumbnail: image.isPrimary,
    })),
    amenities: (roomType.amenities || []).map(({ amenity }) => ({
      id: amenity.id,
      label: amenity.label,
    })),
  };
}

function directUserRoleName(user) {
  if (!user) return null;
  if (user.type !== "STAFF") return "USER";
  if (user.staff?.isAdmin) return "ADMIN";
  return normalizeRole(user.staff?.position);
}

function shortDirectUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phone: user.phone,
    roleName: directUserRoleName(user),
    active: user.isActive,
  };
}

function financialFields(invoice) {
  if (!invoice) return {};
  const items = invoice.items || [];
  const payments = invoice.payments || [];
  const totals = calculateInvoiceTotals({
    items,
    discountAmount: invoice.discountAmount,
    payments,
  });
  const roomAmount = items
    .filter((item) => item.type === "ROOM")
    .reduce(
      (total, item) => total.plus(toMoney(item.unitPrice).times(item.quantity)),
      toMoney(0),
    )
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const roomDiscountAmount = toMoney(invoice.discountAmount);
  const roomFinalAmount = Prisma.Decimal.max(
    roomAmount.minus(roomDiscountAmount),
    0,
  ).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const depositPaidAmount = getSuccessfulPaidAmountByTypes(payments, ["DEPOSIT"]);
  const roomPaymentPaidAmount = getSuccessfulPaidAmountByTypes(payments, [
    "DEPOSIT",
    "ROOM_PAYMENT",
  ]);
  return {
    finalAmount: Number(totals.payableAmount),
    remainingAmount: Number(toMoney(invoice.remainingAmount)),
    roomAmount: Number(roomAmount),
    roomDiscountAmount: Number(roomDiscountAmount),
    roomFinalAmount: Number(roomFinalAmount),
    depositPaidAmount: Number(depositPaidAmount),
    roomPaymentPaidAmount: Number(roomPaymentPaidAmount),
  };
}

export const bookingReadInclude = Object.freeze({
  room: {
    include: {
      roomType: {
        include: {
          amenities: { include: { amenity: true } },
          images: { orderBy: [{ isPrimary: "desc" }, { id: "asc" }] },
        },
      },
    },
  },
  customer: { include: { user: true } },
  staff: { include: { user: true } },
  invoice: {
    include: {
      items: true,
      payments: true,
      invoicePromotions: true,
    },
  },
  review: { select: { id: true } },
  cancelReason: { include: { cancelledBy: { include: { staff: true } } } },
  housekeepingTasks: {
    where: { type: "INSPECTION" },
    orderBy: { id: "asc" },
    take: 1,
    select: { id: true, status: true },
  },
});

export function presentBooking(booking) {
  const inspectionTask = booking.housekeepingTasks?.[0] ?? null;
  const response = {
    id: booking.id,
    bookingCode: booking.bookingCode,
    invoiceId: booking.invoice?.id,
    room: {
      id: booking.room.id,
      name: booking.room.name,
      roomType: roomTypeResponse(booking.room.roomType),
    },
    checkInDate: booking.checkIn.toISOString().slice(0, 10),
    checkOutDate: booking.checkOut.toISOString().slice(0, 10),
    status: booking.status,
    bookingForSomeoneElse: booking.guestType === "OTHER",
    guestName: booking.fullName,
    guestPhone: booking.phone,
    refundable: booking.refundable,
    inspected: inspectionTask?.status === "DONE",
    hasReview: Boolean(booking.review),
    ...financialFields(booking.invoice),
  };
  const customerResponse = shortUser(booking.customer, "USER");
  const staffResponse = shortUser(
    booking.staff,
    booking.staff?.isAdmin ? "ADMIN" : normalizeRole(booking.staff?.position),
  );
  if (customerResponse) response.customer = customerResponse;
  if (staffResponse) response.staff = staffResponse;
  if (inspectionTask) response.inspectionTaskId = inspectionTask.id;
  if (booking.arrivalTime != null)
    response.estimatedArrivalTime = normalizeLocalTime(booking.arrivalTime);
  if (booking.email != null) response.guestEmail = booking.email;
  if (booking.cancelReason) {
    const reason = booking.cancelReason;
    response.cancelReason = {
      id: reason.id,
      bookingId: reason.bookingId,
      reason: reason.content,
      staffCancel: reason.staffCancel,
      cancelledBy: shortDirectUser(reason.cancelledBy),
      createdAt: reason.createdAt,
      updatedAt: reason.updatedAt,
    };
  }
  return response;
}

export function presentCreatedBooking({ booking, invoice, room, customer, staff }) {
  return presentBooking({
    ...booking,
    room,
    customer,
    staff,
    invoice: {
      ...invoice,
      items: invoice.items || [],
      payments: invoice.payments || [],
      invoicePromotions: invoice.invoicePromotions || [],
    },
    review: null,
    cancelReason: null,
    housekeepingTasks: [],
  });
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
