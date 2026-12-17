import swaggerJsdoc from "swagger-jsdoc";
import { authPaths, authSchemas } from "./auth.docs.js";
import { roomPaths, roomSchemas } from "./rooms.docs.js";
import { promotionPaths, promotionSchemas } from "./promotions.docs.js";
import { commonSchemas } from "./common.docs.js";
import { pricingPaths, pricingSchemas } from "./pricing.docs.js";
import { bookingPaths, bookingSchemas } from "./bookings.docs.js";
import { reviewPaths, reviewSchemas } from "./reviews.docs.js";
import { paymentPaths, paymentSchemas } from "./payments.docs.js";
import { invoicePaths, invoiceSchemas } from "./invoices.docs.js";
import { employeePaths, employeeSchemas } from "./employees.docs.js";
import { housekeepingPaths, housekeepingSchemas } from "./housekeepings.docs.js";
import { shiftPaths, shiftSchemas } from "./shifts.docs.js";
import { servicePaths, serviceSchemas } from "./services.docs.js";
import { amenityPaths, amenitySchemas } from "./amenities.docs.js";
import { settingPaths, settingSchemas } from "./settings.docs.js";
import { maintenancePaths, maintenanceSchemas } from "./maintenance.docs.js";
import { guestRequestPaths, guestRequestSchemas } from "./guest-requests.docs.js";
import { guestPaths, guestSchemas } from "./guest.docs.js";
import { cashierPaths, cashierSchemas } from "./cashier.docs.js";
import { ratePaths, rateSchemas } from "./rate.docs.js";
import { auditPaths, auditSchemas } from "./audit.docs.js";
import { attendancePaths, attendanceSchemas } from "./attendance.docs.js";
import { reportPaths, reportSchemas } from "./report.docs.js";
import { dashboardPaths, dashboardSchemas } from "./dashboard.docs.js";
import { webhookPaths, webhookSchemas } from "./webhooks.docs.js";

const port = process.env.PORT || 3001;

export const swaggerSpec = swaggerJsdoc({
  definition: {
    openapi: "3.0.3",
    info: {
      title: "Hotel Management API",
      version: "0.1.0",
      description: "Express + Prisma API documentation",
    },
    servers: [
      {
        url: process.env.SWAGGER_SERVER_URL || `http://localhost:${port}`,
        description: "Configured API server",
      },
    ],
    tags: [
      {
        name: "Authentication",
        description: "Registration, login, JWT lifecycle, and password reset",
      },
      { name: "My Profile", description: "Authenticated self-service profile operations" },
      { name: "Public - Rooms", description: "Public Room reads" },
      { name: "Admin - Rooms", description: "Administrative Room management" },
      { name: "Staff - Rooms", description: "Operational Room access" },
      { name: "Public - Room Types", description: "Public Room Type reads and availability" },
      { name: "Admin - Room Types", description: "Administrative Room Type management" },
      { name: "Staff - Room Types", description: "Operational Room Type reads" },
      { name: "Admin - Promotions", description: "Promotion management" },
      { name: "Staff - Promotions", description: "Read-only Promotion access" },
      { name: "Pricing", description: "Java-compatible quote pricing" },
      { name: "Bookings — Customer/Public", description: "Customer-owned and optional-auth Booking operations" },
      { name: "Bookings — Staff", description: "Permission-protected operational Booking API" },
      { name: "Reviews — Public", description: "Active Room Type Review reads and overview" },
      { name: "Reviews — Customer", description: "Customer-owned Review operations" },
      { name: "Reviews — Staff", description: "Staff-domain Review reads and moderation" },
      { name: "Public - Payments", description: "Optional-auth Payment operations" },
      { name: "My - Payments", description: "Customer-owned Payment detail" },
      { name: "Staff - Payments", description: "Permission-protected Payment detail" },
      { name: "Admin - Payments", description: "Permission-protected Payment operations" },
      { name: "Provider Webhooks", description: "Provider-authenticated callbacks; no customer JWT" },
      { name: "Public - Invoices", description: "Current public Invoice detail contract" },
      { name: "Admin - Invoices", description: "Permission-protected Invoice operations" },
      { name: "Staff - Invoices", description: "Focused permission-protected InvoiceItem operations" },
      { name: "Admin - Employees", description: "Employee administration" },
      { name: "Staff - Employees", description: "Canonical permission-protected employee reads" },
      { name: "Admin - Housekeeping", description: "Housekeeping task operations" },
      { name: "Staff - Housekeeping", description: "Canonical operational Housekeeping task API" },
      { name: "Admin - Shifts", description: "Shift scheduling operations" },
      { name: "Staff - Shifts", description: "Canonical Shift schedule reads" },
      { name: "Staff - Extra Services", description: "Canonical active Extra Service reads" },
      { name: "Admin - Services", description: "Extra Service administration" },
      { name: "Staff - Amenities", description: "Canonical permission-protected Amenity reads" },
      { name: "Public - Settings", description: "Hotel info and guest-facing policy" },
      { name: "Staff - Settings", description: "Hotel configuration reads" },
      { name: "Admin - Settings", description: "Hotel configuration updates" },
      { name: "Staff - Maintenance", description: "Issue reports for rooms and common areas" },
      { name: "Admin - Dashboard", description: "Dashboard and statistics" },
      { name: "Staff - Statistics", description: "Canonical staff statistics API" },
      { name: "Operations", description: "Operational health endpoints" },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description: "Access JWT. Each authenticated request also requires a current active User and derives authorization from the persisted canonical role.",
        },
        sepayWebhookSignature: {
          type: "apiKey",
          in: "header",
          name: "X-SePay-Signature",
          description: "HMAC-SHA256 signature in `sha256=<hex>` format.",
        },
        sepayWebhookTimestamp: {
          type: "apiKey",
          in: "header",
          name: "X-SePay-Timestamp",
          description: "Unix timestamp in seconds; accepted within ±300 seconds.",
        },
        sepayRefundWebhookSignature: {
          type: "apiKey",
          in: "header",
          name: "X-SePay-Signature",
          description: "HMAC-SHA256 signature made with the dedicated outbound-refund webhook secret.",
        },
        sepayRefundWebhookTimestamp: {
          type: "apiKey",
          in: "header",
          name: "X-SePay-Timestamp",
          description: "Unix timestamp in seconds; accepted within ±300 seconds.",
        },
      },
      schemas: {
        ...commonSchemas, ...authSchemas, ...roomSchemas, ...promotionSchemas,
        ...pricingSchemas, ...bookingSchemas, ...reviewSchemas, ...paymentSchemas,
        ...invoiceSchemas, ...employeeSchemas, ...housekeepingSchemas,
        ...shiftSchemas, ...serviceSchemas, ...amenitySchemas, ...settingSchemas, ...maintenanceSchemas, ...guestRequestSchemas, ...guestSchemas, ...cashierSchemas, ...rateSchemas, ...auditSchemas, ...attendanceSchemas, ...reportSchemas, ...dashboardSchemas,
        ...webhookSchemas,
      },
    },
    paths: {
      "/health": {
        get: {
          tags: ["Operations"],
          summary: "Health check",
          responses: {
            200: {
              description: "Service is healthy",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["ok"],
                    properties: { ok: { type: "boolean", enum: [true] } },
                  },
                },
              },
            },
          },
        },
      },
      ...authPaths, ...roomPaths, ...promotionPaths, ...pricingPaths,
      ...bookingPaths, ...reviewPaths, ...paymentPaths, ...invoicePaths,
      ...employeePaths, ...housekeepingPaths, ...shiftPaths, ...servicePaths,
      ...amenityPaths, ...settingPaths, ...maintenancePaths, ...guestRequestPaths, ...guestPaths, ...cashierPaths, ...ratePaths, ...auditPaths, ...attendancePaths, ...reportPaths, ...dashboardPaths, ...webhookPaths,
    },
  },
  apis: [],
});
