import { bearerSecurity, errorResponse, responses } from "./common.docs.js";

const errors = (entries) => Object.fromEntries(entries.map(([status, description]) => [status, errorResponse(description)]));
const auth = [[401, "Unauthenticated"], [403, "Role not allowed"], [500, "Internal server error"]];
const tag = ["Staff - Reports"];
const month = (name, description) => ({ name, in: "query", description, schema: { type: "string", example: "2026-11" } });
const kpi = (description) => ({ type: "object", description, properties: { value: { type: "number" }, previous: { type: "number" }, delta: { type: "number", nullable: true } } });

export const reportSchemas = {
  MonthlyReport: {
    type: "object",
    description: "Sold nights are nights of bookings that are not cancelled or no-show; room revenue is the ROOM invoice items spread evenly over the stay. The current month counts up to today.",
    properties: {
      month: { type: "string" }, compare: { type: "string" }, partial: { type: "boolean" }, countedThrough: { type: "string", format: "date", nullable: true },
      rooms: { type: "integer" }, availableNights: { type: "integer" }, soldNights: { type: "integer" },
      kpis: { type: "object", properties: { occupancy: kpi("Percent; delta in points."), adr: kpi("Room revenue ÷ sold nights; delta in %."), revpar: kpi("Room revenue ÷ available nights; delta in %."), roomRevenue: kpi("Delta in %.") } },
      yearly: { type: "array", items: { type: "object", properties: { month: { type: "string" }, label: { type: "string" }, revenue: { type: "number", nullable: true }, occupancy: { type: "number", nullable: true }, partial: { type: "boolean" } } } },
      sources: { type: "array", items: { type: "object", properties: { key: { type: "string", enum: ["WEBSITE", "FRONT_DESK"] }, count: { type: "integer" }, percent: { type: "number" } } } },
      cancelRate: { type: "number" }, averageStay: { type: "number" }, averageLeadDays: { type: "number" },
      byRoomType: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" }, rooms: { type: "integer" }, soldNights: { type: "integer" }, occupancy: { type: "number" }, adr: { type: "number" }, revenue: { type: "number" }, share: { type: "number" } } } },
      total: { type: "object" },
      lowestOccupancy: { type: "object", nullable: true },
    },
  },
};

export const reportPaths = {
  "/api/staff/reports": {
    get: {
      tags: tag, security: bearerSecurity, description: "ADMIN or MANAGER. Monthly report: occupancy, ADR, RevPAR, room revenue against a comparison month, the year by month, booking sources, cancel rate, stay length, lead time and room types.",
      parameters: [month("month", "Report month; default this month."), month("compare", "Comparison month; default the month before.")],
      responses: { 200: responses({ data: { $ref: "#/components/schemas/MonthlyReport" } })[200], ...errors([[400, "Invalid month"], ...auth]) },
    },
  },
  "/api/staff/reports/export": {
    get: {
      tags: tag, security: bearerSecurity, description: "ADMIN or MANAGER. The monthly report as bao-cao-thang-MM-YYYY.xlsx (overview, room types, months).",
      parameters: [month("month", "Report month."), month("compare", "Comparison month.")],
      responses: { 200: { description: "Excel file", content: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } }, ...errors([[400, "Invalid month"], ...auth]) },
    },
  },
};
