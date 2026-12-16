import { prisma } from "../config/prisma.js";
import {
  getDashboardBookingStats,
  getDashboardOccupancy,
  getDashboardOverview,
  getDashboardRevenue,
  listDashboardBookings,
} from "../services/dashboard.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

// Factories take an injectable client and clock so tests can run without a DB.
// (The second parameter is kept for backwards compatibility; errors are now
// logged by the shared error handler.)
export function createDashboardBookingListHandlers(client = prisma, _log, clock = () => new Date()) {
  const list = (dateField, name) => asyncHandler(async (req, res) => {
    const { items, pagination } = await listDashboardBookings(client, {
      dateField, now: clock(), query: req.query,
    });
    return success(res, items, "OK", 200, pagination);
  }, { name });

  return {
    getDashboardCheckins: list("checkIn", "getDashboardCheckins"),
    getDashboardCheckouts: list("checkOut", "getDashboardCheckouts"),
  };
}

export const { getDashboardCheckins, getDashboardCheckouts } = createDashboardBookingListHandlers();

export function createDashboardAggregateHandlers(client = prisma, _log, clock = () => new Date()) {
  const handle = (load, name) => asyncHandler(async (req, res) => {
    return success(res, await load(req), "OK", 200);
  }, { name });

  return {
    getDashboardSummary: handle(() => getDashboardOverview(client, clock()), "getDashboardSummary"),
    getMonthlyKpis: handle(() => getDashboardOccupancy(client, clock()), "getMonthlyKpis"),
    getMonthlyRevenue: handle(() => getDashboardRevenue(client, clock()), "getMonthlyRevenue"),
    getMonthlyBookingStats: handle(
      (req) => getDashboardBookingStats(client, req.query?.month, clock()),
      "getMonthlyBookingStats",
    ),
  };
}

export const {
  getDashboardSummary,
  getMonthlyKpis,
  getMonthlyRevenue,
  getMonthlyBookingStats,
} = createDashboardAggregateHandlers();
