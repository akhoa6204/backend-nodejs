import { bearerSecurity, errorResponse, idParameter, jsonBody, limitParameter, pageParameter, protectedDescription, qParameter, responses, topLevelPaginatedResponse } from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const writable = {
  name: { type: "string", minLength: 1 }, description: { type: "string", minLength: 1 }, code: { type: "string", nullable: true },
  discountType: { type: "string", enum: ["PERCENTAGE", "FIXED_AMOUNT", "FREE_NIGHTS", "FIXED_PRICE", "FREE_SERVICE"], description: "FREE_NIGHTS: discountValue là số đêm miễn phí; FIXED_PRICE: giá cố định mỗi đêm; FREE_SERVICE: discountValue là số lượng dịch vụ tặng (giftServiceId)" }, discountValue: { type: "number", minimum: 0, exclusiveMinimum: true }, startDate: { type: "string", format: "date" }, endDate: { type: "string", format: "date" },
  autoApplied: { type: "boolean" }, priority: { type: "integer", minimum: 1, maximum: 100 }, stackable: { type: "boolean" }, quotaTotal: { type: "integer", minimum: 1 },
  scope: { type: "string", enum: ["ROOM", "SERVICE", "INVOICE"] }, minTotal: { type: "number", minimum: 0, nullable: true }, maxDiscountAmount: { type: "number", minimum: 0, nullable: true },
  roomTypeIds: { type: "array", items: { type: "integer", minimum: 1 }, nullable: true }, minNights: { type: "integer", minimum: 1, nullable: true },
  minAdvanceDays: { type: "integer", minimum: 0, nullable: true }, maxAdvanceDays: { type: "integer", minimum: 0, nullable: true }, giftServiceId: { type: "integer", minimum: 1, nullable: true },
};

export const promotionSchemas = {
  Promotion: { type: "object", required: ["id", "name", "description", "discountType", "discountValue", "startDate", "endDate", "active", "autoApplied", "priority", "stackable", "quotaUsed", "quotaTotal", "scope"], properties: { id: { type: "integer", minimum: 1 }, ...writable, active: { type: "boolean", readOnly: true }, quotaUsed: { type: "integer", minimum: 0, readOnly: true }, status: { type: "string", enum: ["ACTIVE", "UPCOMING", "SOLD_OUT", "EXPIRED", "DISABLED"], readOnly: true } } },
  PromotionCreateRequest: { type: "object", required: ["name", "description", "discountType", "discountValue", "startDate", "endDate", "priority", "quotaTotal", "scope"], additionalProperties: false, properties: writable },
  PromotionPatchRequest: { type: "object", additionalProperties: false, properties: writable },
};

const listParameters = [pageParameter, limitParameter(10), qParameter("Searches active Promotion code or name.")];
const id = idParameter("id", "Promotion identifier.");
const read = (tag) => ({ tags: [tag], security: bearerSecurity, description: protectedDescription("PROMOTION_READ"), parameters: [id], responses: responses({ data: ref("Promotion"), errors: [400, 401, 403, 404, 500] }) });
const list = (tag) => ({ tags: [tag], security: bearerSecurity, description: protectedDescription("PROMOTION_READ"), parameters: listParameters, responses: { 200: topLevelPaginatedResponse(ref("Promotion")), 401: errorResponse("Unauthenticated"), 403: errorResponse("Forbidden"), 500: errorResponse("Internal server error") } });

export const promotionPaths = {
  "/api/admin/promotions": {
    get: list("Admin - Promotions"),
    post: { tags: ["Admin - Promotions"], security: bearerSecurity, description: protectedDescription("PROMOTION_CREATE"), requestBody: jsonBody("PromotionCreateRequest", { name: "Summer Sale", description: "Room promotion", code: "SUMMER", discountType: "PERCENTAGE", discountValue: 10, startDate: "2026-09-01", endDate: "2026-09-30", autoApplied: false, priority: 80, stackable: true, quotaTotal: 100, scope: "ROOM", minTotal: 0, maxDiscountAmount: 500000 }), responses: responses({ success: 201, data: ref("Promotion"), errors: [400, 401, 403, 409, 500] }) },
  },
  "/api/admin/promotions/{id}": {
    get: read("Admin - Promotions"),
    patch: { tags: ["Admin - Promotions"], security: bearerSecurity, description: protectedDescription("PROMOTION_UPDATE", "All fields are optional; id, active, and quotaUsed are read-only."), parameters: [id], requestBody: jsonBody("PromotionPatchRequest", { priority: 90, stackable: false }, false), responses: responses({ data: ref("Promotion"), errors: [400, 401, 403, 404, 409, 500] }) },
    delete: { tags: ["Admin - Promotions"], security: bearerSecurity, description: protectedDescription("PROMOTION_DELETE"), parameters: [id], responses: responses({ errors: [400, 401, 403, 404, 500] }) },
  },
  "/api/staff/promotions": { get: list("Staff - Promotions") },
  "/api/staff/promotions/{id}": { get: read("Staff - Promotions") },
};
