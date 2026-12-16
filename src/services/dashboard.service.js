import { AppError } from "../utils/app-error.js";
import { presentBooking } from "../presenters/booking.presenter.js";
import { Prisma } from "@prisma/client";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { buildOffsetMeta, parsePageLimitQuery } from "../utils/pagination.js";

dayjs.extend(utc);
dayjs.extend(timezone);

export const DASHBOARD_TIME_ZONE = "Asia/Ho_Chi_Minh";
const NON_OCCUPYING_STATUSES = Object.freeze(["CANCELLED", "CHECKED_OUT", "NO_SHOW"]);
const SUCCESS_BOOKING_STATUSES = Object.freeze(["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"]);

const SAFE_USER_FIELDS = Object.freeze({
  id: true,
  fullName: true,
  email: true,
  phone: true,
  isActive: true,
});

export const DASHBOARD_BOOKING_SELECT = Object.freeze({
  id: true,
  bookingCode: true,
  checkIn: true,
  checkOut: true,
  arrivalTime: true,
  status: true,
  guestType: true,
  fullName: true,
  phone: true,
  email: true,
  refundable: true,
  room: {
    select: {
      id: true,
      name: true,
      roomType: {
        select: {
          id: true,
          name: true,
          description: true,
          capacity: true,
          basePrice: true,
          images: {
            select: { id: true, url: true, publicId: true, alt: true, isPrimary: true },
            orderBy: [{ isPrimary: "desc" }, { id: "asc" }],
          },
          amenities: {
            select: { amenity: { select: { id: true, label: true } } },
          },
        },
      },
    },
  },
  customer: { select: { user: { select: SAFE_USER_FIELDS } } },
  staff: {
    select: {
      position: true,
      isAdmin: true,
      user: { select: SAFE_USER_FIELDS },
    },
  },
  invoice: {
    select: {
      id: true,
      remainingAmount: true,
      discountAmount: true,
      items: { select: { type: true, unitPrice: true, quantity: true } },
      payments: { select: { type: true, status: true, amount: true } },
    },
  },
  review: { select: { id: true } },
  cancelReason: {
    select: {
      id: true,
      bookingId: true,
      content: true,
      staffCancel: true,
      createdAt: true,
      updatedAt: true,
      cancelledBy: {
        select: {
          ...SAFE_USER_FIELDS,
          type: true,
          staff: { select: { position: true, isAdmin: true } },
        },
      },
    },
  },
  housekeepingTasks: {
    where: { type: "INSPECTION" },
    orderBy: { id: "asc" },
    take: 1,
    select: { id: true, status: true },
  },
});

export class DashboardReadError extends AppError {
  constructor(code, message, status = 400) {
    super(code, message, status);
    this.name = "DashboardReadError";
  }
}

export async function listDashboardBookings(client, { dateField, now, query = {} }) {
  const { page, limit, skip } = parseDashboardPagination(query);
  const where = dashboardBookingWhere(dateField, now);
  const [items, total] = await Promise.all([
    client.booking.findMany({
      where,
      select: DASHBOARD_BOOKING_SELECT,
      orderBy: { id: "asc" },
      skip,
      take: limit,
    }),
    client.booking.count({ where }),
  ]);
  return { items: items.map(presentBooking), pagination: buildOffsetMeta({ page, limit, total }) };
}

export function parseDashboardPagination(query = {}) {
  return parsePageLimitQuery(query, {
    defaultLimit: 10,
    maxLimit: 100,
    allowNumber: true,
    createError: ({ field, reason, maxLimit }) => new DashboardReadError(
      "INVALID_PAGINATION",
      reason === "MAX_EXCEEDED"
        ? `${field} must be at most ${maxLimit}`
        : `${field} must be a positive integer`,
    ),
  });
}

export function hotelCalendarDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: DASHBOARD_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return new Date(`${value.year}-${value.month}-${value.day}T00:00:00.000Z`);
}

export function dashboardBookingWhere(dateField, now = new Date()) {
  return {
    [dateField]: hotelCalendarDate(now),
    status: { not: "NO_SHOW" },
  };
}

function dateOnly(year, monthIndex, day) {
  return new Date(Date.UTC(year, monthIndex, day));
}

function hotelNow(now) {
  return dayjs(now).tz(DASHBOARD_TIME_ZONE);
}

export function dashboardDateContext(now = new Date()) {
  const local = hotelNow(now);
  const year = local.year();
  const monthIndex = local.month();
  const day = local.date();
  const mondayOffset = (local.day() + 6) % 7;
  const weekStart = local.startOf("day").subtract(mondayOffset, "day");
  return {
    today: dateOnly(year, monthIndex, day),
    tomorrowDateTime: local.startOf("day").add(1, "day").toDate(),
    monthDateTimeStart: local.startOf("month").toDate(),
    weekDateTimeStart: weekStart.toDate(),
    weekDateTimeEnd: weekStart.add(7, "day").toDate(),
    monthDateStart: dateOnly(year, monthIndex, 1),
    monthDateEnd: dateOnly(year, monthIndex + 1, 0),
    monthDateTimeEnd: local.startOf("month").add(1, "month").toDate(),
    year,
    month: monthIndex + 1,
  };
}

export function parseDashboardYearMonth(value, now = new Date()) {
  if (value === undefined || value === null) {
    const local = hotelNow(now);
    return { year: local.year(), month: local.month() + 1 };
  }
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value)) {
    throw new DashboardReadError("INVALID_MONTH", "month must use YYYY-MM format");
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  if (!Number.isSafeInteger(year) || year < 1 || month < 1 || month > 12) {
    throw new DashboardReadError("INVALID_MONTH", "month must be a valid YearMonth");
  }
  return { year, month };
}

export function dashboardMonthDateRange({ year, month }) {
  return {
    start: dateOnly(year, month - 1, 1),
    end: dateOnly(year, month, 1),
  };
}

async function invoiceRevenue(client, start, end) {
  const invoices = await client.invoice.findMany({
    where: { status: "DONE", paidAt: { gte: start, lt: end } },
    select: { subtotal: true, discountAmount: true },
  });
  const revenue = invoices.reduce(
    (sum, invoice) => sum.plus(invoice.subtotal).minus(invoice.discountAmount),
    new Prisma.Decimal(0),
  );
  return Number(revenue);
}

export async function getDashboardOverview(client, now = new Date()) {
  const range = dashboardDateContext(now);
  const blockingBooking = {
    checkIn: { lt: range.today },
    checkOut: { gt: range.today },
    status: { notIn: NON_OCCUPYING_STATUSES },
  };
  const [todayBookings, totalRooms, availableRooms, weekRevenue, newCustomers] =
    await Promise.all([
      client.booking.count({
        where: { checkIn: range.today, status: { not: "NO_SHOW" } },
      }),
      client.room.count(),
      client.room.count({
        where: { isActive: true, bookings: { none: blockingBooking } },
      }),
      invoiceRevenue(client, range.weekDateTimeStart, range.weekDateTimeEnd),
      client.user.count({
        where: {
          type: "CUSTOMER",
          createdAt: { gte: range.monthDateTimeStart, lte: range.tomorrowDateTime },
        },
      }),
    ]);
  return {
    todayBookings,
    totalRooms,
    availableRooms,
    occupancyPct: totalRooms === 0
      ? 0
      : Math.round(((totalRooms - availableRooms) / totalRooms) * 100),
    weekRevenue,
    newCustomers,
  };
}

export async function getDashboardOccupancy(client, now = new Date()) {
  const range = dashboardDateContext(now);
  const [totalRooms, occupied, totalRevenue] = await Promise.all([
    client.room.count(),
    client.booking.findMany({
      where: {
        checkIn: { lte: range.monthDateEnd },
        checkOut: { gte: range.monthDateStart },
        status: { notIn: NON_OCCUPYING_STATUSES },
      },
      distinct: ["roomId"],
      select: { roomId: true },
    }),
    invoiceRevenue(client, range.monthDateTimeStart, range.monthDateTimeEnd),
  ]);
  return {
    totalRevenue,
    totalRevenueDeltaPct: 0,
    occupancyPct: totalRooms === 0
      ? 0
      : Math.round((occupied.length / totalRooms) * 100),
    occupancyDeltaPct: 0,
  };
}

export async function getDashboardRevenue(client, now = new Date()) {
  const current = hotelNow(now).startOf("month");
  const first = current.subtract(5, "month");
  const months = await Promise.all(
    Array.from({ length: 6 }, async (_, index) => {
      const month = first.add(index, "month");
      return {
        month: month.format("YYYY-MM"),
        label: `T${month.month() + 1}`,
        revenue: await invoiceRevenue(
          client,
          month.toDate(),
          month.add(1, "month").toDate(),
        ),
      };
    }),
  );
  return { months };
}

export async function getDashboardBookingStats(client, monthValue, now = new Date()) {
  const parsed = parseDashboardYearMonth(monthValue, now);
  const range = dashboardMonthDateRange(parsed);
  const where = { checkIn: { gte: range.start, lt: range.end } };
  const [total, success, cancelled] = await Promise.all([
    client.booking.count({ where }),
    client.booking.count({
      where: { ...where, status: { in: SUCCESS_BOOKING_STATUSES } },
    }),
    client.booking.count({ where: { ...where, status: "CANCELLED" } }),
  ]);
  return {
    month: `${String(parsed.year).padStart(4, "0")}-${String(parsed.month).padStart(2, "0")}`,
    total,
    success,
    cancelled,
    cancelRate: total === 0 ? 0 : Math.round((cancelled * 100) / total),
  };
}
