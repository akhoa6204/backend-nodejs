import {
  bearerSecurity, errorResponse, limitParameter, pageParameter, responses,
  topLevelPaginatedResponse,
} from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
export const dashboardSchemas = {
  DashboardOverview: {
    type: "object", additionalProperties: false,
    required: ["todayBookings", "totalRooms", "availableRooms", "occupancyPct", "weekRevenue", "newCustomers"],
    properties: {
      todayBookings: { type: "integer" }, totalRooms: { type: "integer" },
      availableRooms: { type: "integer" }, occupancyPct: { type: "integer" },
      weekRevenue: { type: "number" }, newCustomers: { type: "integer" },
    },
  },
  DashboardOccupancy: {
    type: "object", additionalProperties: false,
    required: ["totalRevenue", "totalRevenueDeltaPct", "occupancyPct", "occupancyDeltaPct"],
    properties: {
      totalRevenue: { type: "number" }, totalRevenueDeltaPct: { type: "number", enum: [0] },
      occupancyPct: { type: "integer" }, occupancyDeltaPct: { type: "number", enum: [0] },
    },
  },
  DashboardMonth: {
    type: "object", additionalProperties: false, required: ["month", "label", "revenue"],
    properties: {
      month: { type: "string", pattern: "^\\d{4}-\\d{2}$", example: "2026-09" },
      label: { type: "string", example: "T9" }, revenue: { type: "number" },
    },
  },
  DashboardRevenue: {
    type: "object", additionalProperties: false, required: ["months"],
    properties: { months: { type: "array", minItems: 6, maxItems: 6, items: ref("DashboardMonth") } },
  },
  DashboardBookingStats: {
    type: "object", additionalProperties: false,
    required: ["month", "total", "success", "cancelled", "cancelRate"],
    properties: {
      month: { type: "string", pattern: "^\\d{4}-\\d{2}$", example: "2026-09" },
      total: { type: "integer" }, success: { type: "integer" },
      cancelled: { type: "integer" }, cancelRate: { type: "integer" },
    },
  },
};

const secured = (roles) => `Requires an authenticated ${roles} role according to the current route middleware.`;
const dashboardLimitParameter = {
  ...limitParameter(10),
  description: "Items per page; must be a positive integer no greater than 100.",
};
const bookingListResponses = {
  200: topLevelPaginatedResponse(ref("BookingResponse")),
  400: errorResponse("Invalid page or limit"), 401: errorResponse("Unauthenticated"),
  403: errorResponse("Forbidden"), 500: errorResponse("Internal server error"),
};
const bookingListOperation = (kind) => ({
  tags: ["Staff - Statistics"], security: bearerSecurity,
  description: `${secured("Admin, Manager, or Receptionist")} Returns today's ${kind} Bookings except NO_SHOW using the safe canonical Booking presenter.`,
  parameters: [pageParameter, dashboardLimitParameter], responses: bookingListResponses,
});
const aggregateResponses = (schema, invalidQuery = false) => responses({
  data: ref(schema), errors: [...(invalidQuery ? [400] : []), 401, 403, 500],
});
const aggregateOperation = (schema, roles, description, parameters) => ({
  tags: ["Staff - Statistics"], security: bearerSecurity,
  description: `${description} ${secured(roles)}`,
  ...(parameters ? { parameters } : {}), responses: aggregateResponses(schema, Boolean(parameters)),
});
const monthParameter = {
  name: "month", in: "query", required: false,
  description: "Strict YearMonth in YYYY-MM format; omission uses the current hotel month.",
  schema: { type: "string", pattern: "^\\d{4}-(?:0[1-9]|1[0-2])$" }, example: "2026-09",
};
const overviewOperation = aggregateOperation(
  "DashboardOverview", "Admin, Manager, or Receptionist",
  "Java-compatible hotel overview using Booking, Room, DONE Invoice and Customer User data.",
);
const occupancyOperation = aggregateOperation(
  "DashboardOccupancy", "Admin or Manager",
  "Java-compatible current-month distinct-room occupancy and DONE Invoice revenue.",
);
const revenueOperation = aggregateOperation(
  "DashboardRevenue", "Admin or Manager",
  "Java-compatible fixed six-month DONE Invoice revenue series, oldest to newest.",
);
const bookingStatsOperation = aggregateOperation(
  "DashboardBookingStats", "Admin or Manager",
  "Java-compatible monthly Booking totals, successful statuses and cancellation rate.",
  [monthParameter],
);

export const dashboardPaths = {
  "/api/staff/stats/overview": { get: overviewOperation },
  "/api/staff/stats/occupancy": { get: occupancyOperation },
  "/api/staff/stats/revenue": { get: revenueOperation },
  "/api/staff/stats/bookings": { get: bookingStatsOperation },
  "/api/staff/stats/checkins": { get: bookingListOperation("checkins") },
  "/api/staff/stats/checkouts": { get: bookingListOperation("checkouts") },
  "/api/staff/stats/reviews": { get: {
    tags: ["Staff - Statistics"], security: bearerSecurity,
    description: "Java-compatible statistics adapter delegating to the closed Review statistics handler. Requires a staff-domain principal and REVIEW_READ.",
    responses: responses({ data: ref("ReviewStaffStats"), errors: [401, 403, 500] }),
  } },
};
