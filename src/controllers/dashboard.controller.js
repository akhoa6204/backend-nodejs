import { prisma } from "../config/prisma.js";
import { success, bad } from "../utils/response.js";
import { buildOffsetMeta } from "../utils/pagination.js";
import baseLogger from "../utils/logger.js";
import { presentBooking } from "../contracts/booking.contract.js";
import {
  DASHBOARD_BOOKING_SELECT,
  DashboardReadError,
  dashboardBookingWhere,
  getDashboardBookingStats,
  getDashboardOccupancy,
  getDashboardOverview,
  getDashboardRevenue,
  parseDashboardPagination,
} from "../services/dashboard.service.js";

const logger = baseLogger.child({
  module: "DashboardController",
});

export function createDashboardBookingListHandlers(
  client = prisma,
  log = logger,
  clock = () => new Date(),
) {
  const list = (dateField, failureMessage) => async (req, res) => {
    try {
      const { page, limit, skip } = parseDashboardPagination(req.query);
      const where = dashboardBookingWhere(dateField, clock());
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
      return success(
        res,
        items.map(presentBooking),
        "OK",
        200,
        buildOffsetMeta({ page, limit, total }),
      );
    } catch (error) {
      if (error instanceof DashboardReadError) {
        return bad(res, error.message, error.status);
      }
      log.error(
        {
          err: error,
          userId: req.user?.id,
          page: req.query?.page,
          limit: req.query?.limit,
        },
        failureMessage,
      );
      return bad(res, "Internal server error", 500);
    }
  };

  return {
    getDashboardCheckins: list("checkIn", "Get dashboard check-ins failed"),
    getDashboardCheckouts: list("checkOut", "Get dashboard check-outs failed"),
  };
}

export const { getDashboardCheckins, getDashboardCheckouts } =
  createDashboardBookingListHandlers();

export function createDashboardAggregateHandlers(
  client = prisma,
  log = logger,
  clock = () => new Date(),
) {
  const handle = (load, failureMessage) => async (req, res) => {
    try {
      return success(res, await load(req), "OK", 200);
    } catch (error) {
      if (error instanceof DashboardReadError) {
        return bad(res, error.message, error.status);
      }
      log.error({ err: error, userId: req.user?.id }, failureMessage);
      return bad(res, "Internal server error", 500);
    }
  };
  return {
    getDashboardSummary: handle(
      () => getDashboardOverview(client, clock()),
      "Get dashboard overview failed",
    ),
    getMonthlyKpis: handle(
      () => getDashboardOccupancy(client, clock()),
      "Get dashboard occupancy failed",
    ),
    getMonthlyRevenue: handle(
      () => getDashboardRevenue(client, clock()),
      "Get dashboard revenue failed",
    ),
    getMonthlyBookingStats: handle(
      (req) => getDashboardBookingStats(client, req.query?.month, clock()),
      "Get dashboard Booking statistics failed",
    ),
  };
}

export const {
  getDashboardSummary,
  getMonthlyKpis,
  getMonthlyRevenue,
  getMonthlyBookingStats,
} = createDashboardAggregateHandlers();
