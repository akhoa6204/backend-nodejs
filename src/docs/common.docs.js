export const bearerSecurity = [{ bearerAuth: [] }];
export const optionalBearerSecurity = [{}, { bearerAuth: [] }];

export const idParameter = (name = "id", description = "Positive numeric resource identifier") => ({
  name,
  in: "path",
  required: true,
  description,
  schema: { type: "integer", minimum: 1 },
  example: 1,
});

export const pageParameter = { name: "page", in: "query", description: "One-based page number.", schema: { type: "integer", minimum: 1, default: 1 }, example: 1 };
export const limitParameter = (defaultValue, maximum = 100) => ({ name: "limit", in: "query", description: `Items per page (clamped to ${maximum}).`, schema: { type: "integer", minimum: 1, maximum, default: defaultValue }, example: defaultValue });
export const qParameter = (description) => ({ name: "q", in: "query", required: false, description, schema: { type: "string" }, example: "deluxe" });
export const dateQuery = (name, description, required = false) => ({ name, in: "query", required, description, schema: { type: "string", format: "date" }, example: "2026-09-10" });

export const jsonBody = (schema, example, required = true) => ({
  required,
  content: { "application/json": { schema: { $ref: `#/components/schemas/${schema}` }, ...(example ? { example } : {}) } },
});

const content = (schema) => ({ "application/json": { schema } });
export const successResponse = (dataSchema = {}, description = "Operation succeeded") => ({
  description,
  content: content({
    type: "object",
    required: ["success", "message", "data"],
    properties: {
      success: { type: "boolean", enum: [true] },
      message: { type: "string" },
      data: { ...dataSchema, nullable: true },
    },
  }),
});
export const topLevelPaginatedResponse = (itemSchema, description = "Paginated operation succeeded") => ({
  description,
  content: content({
    type: "object",
    required: ["success", "message", "data", "pagination"],
    properties: {
      success: { type: "boolean", enum: [true] },
      message: { type: "string" },
      data: { type: "array", items: itemSchema },
      pagination: { $ref: "#/components/schemas/Pagination" },
    },
  }),
});
const errorExample = (description, status) => {
  if (status === 401) return "Unauthenticated";
  if (status === 403) return "You do not have permission";
  if (status === 404) return "Not found";
  if (status === 409) return "Conflict";
  if (status === 500) return "Internal server error";
  if (/server|internal|failure/i.test(description)) return "Internal server error";
  if (/forbidden/i.test(description)) return "You do not have permission";
  if (/unauthenticated/i.test(description)) return "Unauthenticated";
  return description || "Invalid request";
};
export const errorResponse = (description, status) => ({
  description,
  content: { "application/json": {
    schema: { $ref: "#/components/schemas/ErrorResponse" },
    example: { success: false, message: errorExample(description, status) },
  } },
});
export const responses = ({ success = 200, data = {}, description, errors = [] } = {}) => ({
  [success]: successResponse(data, description),
  ...Object.fromEntries(errors.map((status) => [status, errorResponse({ 400: "Invalid request", 401: "Unauthenticated", 403: "Forbidden", 404: "Resource not found", 409: "Conflict", 500: "Internal server error" }[status] || "Error", status)])),
});
export const protectedDescription = (permission, text = "") => `${text}${text ? " " : ""}Requires the ${permission} permission.`;

export const commonSchemas = {
  SuccessResponse: {
    type: "object", required: ["success", "message", "data"],
    properties: { success: { type: "boolean", example: true }, message: { type: "string", example: "OK" }, data: { nullable: true } },
  },
  ErrorResponse: {
    type: "object", required: ["success", "message"],
    properties: { success: { type: "boolean", enum: [false], example: false }, message: { type: "string", description: "Safe status or domain error message." }, details: { nullable: true, description: "Optional safe validation details.", oneOf: [{ type: "object", additionalProperties: true }, { type: "array", items: {} }, { type: "string" }] } },
  },
  Pagination: {
    type: "object", required: ["page", "limit", "total", "totalPages", "hasPrev", "hasNext"],
    properties: {
      page: { type: "integer", minimum: 1 }, limit: { type: "integer", minimum: 1 }, total: { type: "integer", minimum: 0 },
      totalPages: { type: "integer", minimum: 0 }, hasPrev: { type: "boolean" }, hasNext: { type: "boolean" },
    },
  },
  RoomStatus: { type: "string", enum: ["VACANT_CLEAN", "VACANT_DIRTY", "OCCUPIED_CLEAN", "OCCUPIED_DIRTY", "OUT_OF_SERVICE"] },
  DiscountType: { type: "string", enum: ["PERCENTAGE", "FIXED_AMOUNT"] },
  DiscountScope: { type: "string", enum: ["ROOM", "SERVICE", "INVOICE"] },
  BookingStatus: { type: "string", enum: ["PENDING", "CONFIRMED", "CANCELLED", "CHECKED_IN", "CHECKED_OUT", "NO_SHOW", "OVERDUE"] },
  ReviewStatus: { type: "string", enum: ["PENDING", "PUBLISHED", "HIDDEN"] },
  EmployeePosition: { type: "string", enum: ["MANAGER", "RECEPTION", "HOUSEKEEPING"], description: "Current external values accepted by employee controllers; JWT canonical alias for RECEPTION is RECEPTIONIST." },
  HousekeepingType: { type: "string", enum: ["INSPECTION", "CLEANING"] },
  HousekeepingStatus: { type: "string", enum: ["PENDING", "IN_PROGRESS", "COMPLETED"], description: "Canonical API status. The internal Prisma DONE value is never exposed." },
  ServiceType: { type: "string", enum: ["SERVICE", "EXTRA_FEE", "MINIBAR", "COMPENSATION"], description: "MINIBAR is billed like a service; COMPENSATION (damage) is billed without service charge and VAT." },
  PaymentMethod: { type: "string", enum: ["CASH", "CARD", "TRANSFER", "MOMO", "ZALOPAY", "VNPAY"] },
  PaymentType: { type: "string", enum: ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT", "REFUND"] },
  PaymentStatus: { type: "string", enum: ["PENDING", "SUCCESS", "FAILED"] },
  InvoiceStatus: { type: "string", enum: ["PENDING", "ACTIVE", "DONE", "CANCELLED"] },
  InvoiceItemType: { type: "string", enum: ["ROOM", "SERVICE", "FEE", "TAX"] },
};
