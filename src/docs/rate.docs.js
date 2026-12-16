import { bearerSecurity, errorResponse, idParameter, jsonBody, protectedDescription, responses } from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const errors = (entries) => Object.fromEntries(entries.map(([status, description]) => [status, errorResponse(description)]));
const auth = [[401, "Unauthenticated"], [403, "Missing permission"], [500, "Internal server error"]];
const ruleType = { type: "string", enum: ["WEEKEND", "SEASON", "LONG_STAY", "EARLY_BIRD", "LAST_MINUTE"] };
const channels = { type: "array", items: { type: "string", enum: ["WEBSITE", "FRONT_DESK", "OTA"] } };
const conditions = {
  type: "object",
  description: "WEEKEND {weekdays: 0-6, 0 = Sunday}; SEASON {from, to}; LONG_STAY {minNights}; EARLY_BIRD {daysBefore}; LAST_MINUTE {withinHours, occupancyBelow}.",
};

export const rateSchemas = {
  RateCalendar: {
    type: "object",
    properties: {
      from: { type: "string", format: "date" }, to: { type: "string", format: "date" },
      days: { type: "array", items: { type: "object", properties: { date: { type: "string", format: "date" }, weekday: { type: "integer" }, holiday: { type: "boolean" }, occupancy: { type: "integer", description: "Percent of sellable rooms booked." } } } },
      roomTypes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "integer" }, name: { type: "string" }, basePrice: { type: "number" },
            rates: { type: "array", items: { type: "object", properties: { date: { type: "string", format: "date" }, price: { type: "number" }, source: { type: "string", enum: ["BASE", "RULE", "OVERRIDE"] }, rule: { type: "object", nullable: true } } } },
          },
        },
      },
    },
  },
  RateChangesRequest: {
    type: "object", required: ["changes"], additionalProperties: false,
    properties: { changes: { type: "array", maxItems: 2000, items: { type: "object", required: ["roomTypeId", "date", "price"], properties: { roomTypeId: { type: "integer" }, date: { type: "string", format: "date" }, price: { type: "number", nullable: true, description: "null goes back to automatic pricing." } } } } },
  },
  BulkRatesRequest: {
    type: "object", required: ["roomTypeIds", "from", "to", "mode", "value"], additionalProperties: false,
    properties: {
      roomTypeIds: { type: "array", items: { type: "integer" } }, from: { type: "string", format: "date" }, to: { type: "string", format: "date" },
      weekdays: { type: "array", items: { type: "integer", minimum: 0, maximum: 6 } }, mode: { type: "string", enum: ["FIXED", "PERCENT", "AMOUNT"] },
      value: { type: "number", description: "Price, percent or amount, applied to the base price." }, preview: { type: "boolean", description: "Only count, do not save." },
    },
  },
  PricingRule: {
    type: "object",
    properties: {
      id: { type: "integer" }, name: { type: "string" }, type: ruleType, adjustmentPercent: { type: "number" }, conditions, channels, isActive: { type: "boolean" },
      createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" },
    },
  },
  PricingRuleRequest: {
    type: "object", required: ["name", "type", "adjustmentPercent", "conditions"], additionalProperties: false,
    properties: { name: { type: "string", maxLength: 80 }, type: ruleType, adjustmentPercent: { type: "number", minimum: -90, maximum: 300 }, conditions, channels, isActive: { type: "boolean" } },
  },
};

const tag = ["Staff - Pricing"];
const id = idParameter("id", "Pricing rule identifier.");

export const ratePaths = {
  "/api/staff/pricing/calendar": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("PRICING_READ", "Nightly price per room type: hand-set price, else base price with the weekend or season rule."),
      parameters: [{ name: "from", in: "query", schema: { type: "string", format: "date" } }, { name: "days", in: "query", schema: { type: "integer", minimum: 1, maximum: 62, default: 14 } }],
      responses: { 200: responses({ data: ref("RateCalendar") })[200], ...errors([[400, "Invalid range"], ...auth]) },
    },
  },
  "/api/staff/pricing/rates": {
    put: {
      tags: tag, security: bearerSecurity, description: protectedDescription("PRICING_UPDATE", "Save hand-set nightly prices from the rate sheet."),
      requestBody: jsonBody("RateChangesRequest", { changes: [{ roomTypeId: 2, date: "2026-12-24", price: 1850000 }] }),
      responses: { 200: responses({ data: { type: "object", properties: { saved: { type: "integer" }, cleared: { type: "integer" } } } })[200], ...errors([[400, "Invalid body"], [404, "Room type not found"], ...auth]) },
    },
  },
  "/api/staff/pricing/rates/bulk": {
    post: {
      tags: tag, security: bearerSecurity, description: protectedDescription("PRICING_UPDATE", "Change many nights at once relative to the base price. preview: true returns the count and new prices without saving."),
      requestBody: jsonBody("BulkRatesRequest", { roomTypeIds: [2, 3], from: "2026-12-24", to: "2027-01-01", mode: "PERCENT", value: 25, preview: true }),
      responses: { 200: responses({ data: { type: "object" } })[200], ...errors([[400, "Invalid body"], [404, "Room type not found"], ...auth]) },
    },
  },
  "/api/staff/pricing/rules": {
    get: { tags: tag, security: bearerSecurity, description: protectedDescription("PRICING_READ"), responses: { 200: responses({ data: { type: "array", items: ref("PricingRule") } })[200], ...errors(auth) } },
    post: {
      tags: tag, security: bearerSecurity, description: protectedDescription("PRICING_CREATE", "Stay rules (long stay, early bird, last minute) together take at most 25% off."),
      requestBody: jsonBody("PricingRuleRequest", { name: "Đặt sớm 30 ngày", type: "EARLY_BIRD", adjustmentPercent: -10, conditions: { daysBefore: 30 }, channels: ["WEBSITE", "FRONT_DESK"] }),
      responses: { 201: responses({ success: 201, data: ref("PricingRule") })[201], ...errors([[400, "Invalid body"], ...auth]) },
    },
  },
  "/api/staff/pricing/rules/{id}": {
    patch: {
      tags: tag, security: bearerSecurity, description: protectedDescription("PRICING_UPDATE", "The type cannot change."), parameters: [id],
      requestBody: jsonBody("PricingRuleRequest", { isActive: false }),
      responses: { 200: responses({ data: ref("PricingRule") })[200], ...errors([[400, "Invalid body"], [404, "Rule not found"], ...auth]) },
    },
    delete: {
      tags: tag, security: bearerSecurity, description: protectedDescription("PRICING_DELETE"), parameters: [id],
      responses: { 200: responses({ data: { type: "object", properties: { id: { type: "integer" } } } })[200], ...errors([[404, "Rule not found"], ...auth]) },
    },
  },
};
