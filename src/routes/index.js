import { authRouter, meRouter } from "./auth.routes.js";
import { adminRoomsRouter, roomsRouter, staffRoomsRouter } from "./room.routes.js";
import { adminBookingsRouter, bookingsRouter } from "./booking.routes.js";
import {
  adminPaymentRouter,
  paymentRouter,
  staffPaymentRouter,
  staffRefundRouter,
} from "./payment.routes.js";
import { webhookRouter } from "./webhook.routes.js";
import { maintenanceRouter } from "./maintenance.routes.js";
import { guestRequestRouter } from "./guest-request.routes.js";
import { guestRouter } from "./guest.routes.js";
import { cashierRouter } from "./cashier.routes.js";
import { pricingRouter } from "./pricing.routes.js";
import { auditRouter } from "./audit.routes.js";
import { attendanceRouter } from "./attendance.routes.js";
import { reportRouter } from "./report.routes.js";
import {
  adminSettingsRouter,
  publicSettingsRouter,
  staffSettingsRouter,
} from "./setting.routes.js";
import { staffExtraServicesRouter } from "./extra-service.routes.js";
import { adminPromotionsRouter, staffPromotionsRouter } from "./promotion.routes.js";
import { reviewsRouter, staffReviewsRouter } from "./review.routes.js";
import {
  roomTypeRoute,
  roomTypeAdminRoute,
  roomTypeStaffRoute,
} from "./room-type.routes.js";
import { staffStatsRoutes } from "./dashboard.routes.js";
import { amenitiesRouter } from "./amenity.routes.js";
import { staffEmployeesRouter } from "./employee.routes.js";
import { staffShiftsRouter } from "./shift.routes.js";
import { staffSearchRouter } from "./search.routes.js";
import { houseKeepingRoutes } from "./housekeeping.routes.js";
import {
  customerInvoiceRoutes,
  invoiceRoutes,
  staffInvoiceRoutes,
} from "./invoice.routes.js";

export const webhookRouteMounts = Object.freeze([
  ["/webhook", webhookRouter],
]);

export const apiRouteMounts = Object.freeze([
  ["/api/auth", authRouter],
  ["/api/me", meRouter],
  ["/api/invoices", customerInvoiceRoutes],
  ["/api/rooms", roomsRouter],
  ["/api/bookings", bookingsRouter],
  ["/api/reviews", reviewsRouter],
  ["/api/room-types", roomTypeRoute],
  ["/api/payments", paymentRouter],
  ["/api/settings", publicSettingsRouter],
  ["/api/staff/rooms", staffRoomsRouter],
  ["/api/staff/bookings", adminBookingsRouter],
  ["/api/staff/room-types", roomTypeStaffRoute],
  ["/api/staff/promotions", staffPromotionsRouter],
  ["/api/staff/payments", staffPaymentRouter],
  ["/api/staff/refunds", staffRefundRouter],
  ["/api/staff/invoices", staffInvoiceRoutes],
  ["/api/staff/housekeepings", houseKeepingRoutes],
  ["/api/staff/shifts", staffShiftsRouter],
  ["/api/staff/employees", staffEmployeesRouter],
  ["/api/staff/extra-services", staffExtraServicesRouter],
  ["/api/staff/reviews", staffReviewsRouter],
  ["/api/staff/stats", staffStatsRoutes],
  ["/api/staff/amenities", amenitiesRouter],
  ["/api/staff/settings", staffSettingsRouter],
  ["/api/staff/maintenance", maintenanceRouter],
  ["/api/staff/guest-requests", guestRequestRouter],
  ["/api/staff/guests", guestRouter],
  ["/api/staff/search", staffSearchRouter],
  ["/api/staff/cashier", cashierRouter],
  ["/api/staff/pricing", pricingRouter],
  ["/api/staff/audit-logs", auditRouter],
  ["/api/staff/attendance", attendanceRouter],
  ["/api/staff/reports", reportRouter],
  ["/api/admin/room-types", roomTypeAdminRoute],
  ["/api/admin/rooms", adminRoomsRouter],
  ["/api/admin/promotions", adminPromotionsRouter],
  ["/api/admin/payments", adminPaymentRouter],
  ["/api/admin/invoices", invoiceRoutes],
  ["/api/admin/settings", adminSettingsRouter],
]);

function registerMounts(app, mounts) {
  for (const [path, router] of mounts) app.use(path, router);
}

export function registerWebhookRoutes(app) {
  registerMounts(app, webhookRouteMounts);
}

export function registerApiRoutes(app) {
  registerMounts(app, apiRouteMounts);
}
