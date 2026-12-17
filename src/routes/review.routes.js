import { Router } from "express";
import {
  auth,
  requirePermission,
  requireRole,
  requireRoles,
} from "../middlewares/auth.middleware.js";
import * as reviewController from "../controllers/review.controller.js";

export const reviewsRouter = Router();
export const staffReviewsRouter = Router();

export function registerBookingReviewRoutes(router) {
  router.post(
    "/:bookingId/review",
    auth(true),
    requireRole("USER"),
    requirePermission("REVIEW_CREATE"),
    reviewController.create,
  );
}

export function registerRoomTypeReviewRoutes(router) {
  router.get("/:roomTypeId/reviews", reviewController.listPublic);
  router.get("/:roomTypeId/reviews/overview", reviewController.publicOverview);
}

export function registerDashboardReviewRoutes(router) {
  router.get(
    "/reviews",
    auth(true),
    requireRoles(["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"]),
    requirePermission("REVIEW_READ"),
    reviewController.staffStats,
  );
}

reviewsRouter.get(
  "/",
  auth(true),
  requireRole("USER"),
  requirePermission("REVIEW_READ"),
  reviewController.listMine,
);

reviewsRouter.get(
  "/:id",
  auth(true),
  requireRole("USER"),
  requirePermission("REVIEW_READ"),
  reviewController.getMine,
);

staffReviewsRouter.get(
  "/",
  auth(true),
  requireRoles(["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"]),
  requirePermission("REVIEW_READ"),
  reviewController.listStaff,
);

staffReviewsRouter.patch(
  "/:id/active",
  auth(true),
  requireRoles(["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"]),
  requirePermission("REVIEW_UPDATE"),
  reviewController.updateActive,
);

staffReviewsRouter.put(
  "/:id/reply",
  auth(true),
  requireRoles(["ADMIN", "MANAGER", "RECEPTIONIST"]),
  requirePermission("REVIEW_UPDATE"),
  reviewController.reply,
);

staffReviewsRouter.get(
  "/stats",
  auth(true),
  requireRoles(["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"]),
  requirePermission("REVIEW_READ"),
  reviewController.staffStats,
);
