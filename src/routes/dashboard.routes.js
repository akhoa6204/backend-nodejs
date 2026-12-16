import { Router } from "express";
import * as dashboardController from "../controllers/dashboard.controller.js";
import { registerDashboardReviewRoutes } from "./review.routes.js";
import { auth, requireRoles } from "../middlewares/auth.middleware.js";

export const staffStatsRoutes = Router();

const dashboardReadAccess = [
  auth(true),
  requireRoles(["ADMIN", "MANAGER", "RECEPTIONIST"]),
];
const dashboardAggregateAccess = [auth(true), requireRoles(["ADMIN", "MANAGER"])];

const registerBookingList = (router, path, handler) =>
  router.get(path, ...dashboardReadAccess, handler);

const registerAggregate = (router, path, access, handler) =>
  router.get(path, ...access, handler);

registerAggregate(
  staffStatsRoutes,
  "/overview",
  dashboardReadAccess,
  dashboardController.getDashboardSummary,
);

registerBookingList(staffStatsRoutes, "/checkins", dashboardController.getDashboardCheckins);
registerBookingList(staffStatsRoutes, "/checkouts", dashboardController.getDashboardCheckouts);

registerDashboardReviewRoutes(staffStatsRoutes);

for (const [canonicalPath, handler] of [
  ["/occupancy", dashboardController.getMonthlyKpis],
  ["/revenue", dashboardController.getMonthlyRevenue],
  ["/bookings", dashboardController.getMonthlyBookingStats],
]) {
  registerAggregate(staffStatsRoutes, canonicalPath, dashboardAggregateAccess, handler);
}
