import {
  bearerSecurity, errorResponse, idParameter, jsonBody, limitParameter,
  pageParameter, protectedDescription, responses, topLevelPaginatedResponse,
} from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const reviewId = idParameter("id", "Review identifier.");
const roomTypeId = idParameter("roomTypeId", "Room Type identifier.");
const rating = { type: "number", nullable: true };
const reviewFields = {
  id: { type: "integer" },
  overall: rating,
  amenities: rating,
  cleanliness: rating,
  comfort: rating,
  locationScore: rating,
  valueForMoney: rating,
  hygiene: rating,
  comment: { type: "string", nullable: true },
  reply: { type: "object", nullable: true, required: ["content", "repliedAt"], properties: { content: { type: "string" }, repliedAt: { type: "string", format: "date-time", nullable: true } }, additionalProperties: false, description: "Hotel reply shown under the review." },
  createdAt: { type: "string", format: "date-time" },
  updatedAt: { type: "string", format: "date-time" },
};

export const reviewSchemas = {
  PublicReview: {
    type: "object",
    required: ["id", "overall", "amenities", "cleanliness", "comfort", "locationScore", "valueForMoney", "hygiene", "comment", "reply", "createdAt", "updatedAt", "displayName"],
    properties: { ...reviewFields, displayName: { type: "string", description: "Masked reviewer display name; never email or phone." } },
    additionalProperties: false,
  },
  ReviewBookingContext: {
    type: "object",
    required: ["id", "bookingCode", "status", "checkInDate", "checkOutDate", "room"],
    properties: {
      id: { type: "integer" }, bookingCode: { type: "string" }, status: ref("BookingStatus"),
      checkInDate: { type: "string", format: "date-time" }, checkOutDate: { type: "string", format: "date-time" },
      room: { type: "object", required: ["id", "name", "roomType"], properties: {
        id: { type: "integer" }, name: { type: "string", nullable: true },
        roomType: { type: "object", required: ["id", "name"], properties: { id: { type: "integer" }, name: { type: "string" } }, additionalProperties: false },
      }, additionalProperties: false },
    },
    additionalProperties: false,
  },
  OwnedReview: {
    type: "object",
    required: [...Object.keys(reviewFields), "bookingId", "active", "booking"],
    properties: { ...reviewFields, bookingId: { type: "integer" }, active: { type: "boolean" }, booking: ref("ReviewBookingContext") },
    additionalProperties: false,
  },
  StaffReview: {
    type: "object",
    required: [...Object.keys(reviewFields), "bookingId", "active", "reviewerName", "booking"],
    properties: { ...reviewFields, bookingId: { type: "integer" }, active: { type: "boolean" }, reviewerName: { type: "string", nullable: true }, booking: ref("ReviewBookingContext") },
    additionalProperties: false,
  },
  ReviewOverview: {
    type: "object", required: ["avgOverall", "totalReviews"], additionalProperties: false,
    properties: { avgOverall: { type: "number" }, totalReviews: { type: "integer", minimum: 0 } },
  },
  ReviewStaffStats: {
    type: "object",
    required: ["avgOverall", "avgAmenities", "avgCleanliness", "avgComfort", "avgLocationScore", "avgValueForMoney", "avgHygiene", "totalActiveReviews", "totalHiddenReviews"],
    additionalProperties: false,
    properties: {
      avgOverall: { type: "number" }, avgAmenities: { type: "number" },
      avgCleanliness: { type: "number" }, avgComfort: { type: "number" },
      avgLocationScore: { type: "number" }, avgValueForMoney: { type: "number" },
      avgHygiene: { type: "number" }, totalActiveReviews: { type: "integer", minimum: 0 },
      totalHiddenReviews: { type: "integer", minimum: 0 },
    },
  },
  Review: { type: "object", properties: { ...reviewFields, bookingId: { type: "integer" }, status: ref("ReviewStatus"), isActive: { type: "boolean" } } },
  ReviewCreateRequest: {
    type: "object",
    required: ["overall", "amenities", "cleanliness", "comfort", "locationScore", "valueForMoney", "hygiene", "comment"],
    additionalProperties: false,
    properties: {
      overall: { type: "integer", minimum: 1, maximum: 5 },
      amenities: { type: "integer", minimum: 1, maximum: 5 },
      cleanliness: { type: "integer", minimum: 1, maximum: 5 },
      comfort: { type: "integer", minimum: 1, maximum: 5 },
      locationScore: { type: "integer", minimum: 1, maximum: 5 },
      valueForMoney: { type: "integer", minimum: 1, maximum: 5 },
      hygiene: { type: "integer", minimum: 1, maximum: 5 },
      comment: { type: "string", minLength: 1 },
    },
  },
  ReviewReplyRequest: { type: "object", required: ["reply"], additionalProperties: false, properties: { reply: { type: "string", nullable: true, maxLength: 2000, description: "null removes the reply." } } },
  ReviewActiveRequest: { type: "object", required: ["active"], additionalProperties: false, properties: { active: { type: "boolean" } } },
};

const pagination = [pageParameter, limitParameter(10)];
const ownedErrors = [400, 401, 403, 404, 500];
const staffDescription = protectedDescription("REVIEW_READ", "Requires a current STAFF-domain principal.");

export const reviewPaths = {
  "/api/bookings/{bookingId}/review": {
    post: {
      tags: ["Reviews — Customer"], security: bearerSecurity,
      description: protectedDescription("REVIEW_CREATE", "Creates the one Review for an owned CHECKED_OUT Booking. Ownership is derived from the authenticated Customer."),
      parameters: [idParameter("bookingId", "Booking identifier.")],
      requestBody: jsonBody("ReviewCreateRequest", { overall: 5, amenities: 5, cleanliness: 5, comfort: 5, locationScore: 5, valueForMoney: 5, hygiene: 5, comment: "Excellent stay" }),
      responses: responses({ success: 201, data: ref("OwnedReview"), errors: [400, 401, 403, 404, 409, 500] }),
    },
  },
  "/api/room-types/{roomTypeId}/reviews": {
    get: { tags: ["Reviews — Public"], parameters: [roomTypeId, ...pagination], responses: {
      200: topLevelPaginatedResponse(ref("PublicReview")), 400: errorResponse("Invalid pagination or Room Type ID"), 500: errorResponse("Internal server error"),
    } },
  },
  "/api/room-types/{roomTypeId}/reviews/overview": {
    get: { tags: ["Reviews — Public"], parameters: [roomTypeId], responses: responses({ data: ref("ReviewOverview"), errors: [400, 500] }) },
  },
  "/api/staff/reviews": {
    get: { tags: ["Reviews — Staff"], security: bearerSecurity, description: staffDescription, parameters: pagination, responses: {
      200: topLevelPaginatedResponse(ref("StaffReview")), 400: errorResponse("Invalid pagination"), 401: errorResponse("Unauthenticated"), 403: errorResponse("Staff principal or permission required"), 500: errorResponse("Internal server error"),
    } },
  },
  "/api/staff/reviews/stats": {
    get: { tags: ["Reviews — Staff"], security: bearerSecurity, description: staffDescription, responses: responses({ data: ref("ReviewStaffStats"), errors: [401, 403, 500] }) },
  },
  "/api/staff/reviews/{id}/active": {
    patch: {
      tags: ["Reviews — Staff"], security: bearerSecurity,
      description: protectedDescription("REVIEW_UPDATE", "Sets only active visibility. Reapplying the current value is idempotent."),
      parameters: [reviewId], requestBody: jsonBody("ReviewActiveRequest", { active: false }),
      responses: responses({ data: ref("StaffReview"), errors: [400, 401, 403, 404, 500] }),
    },
  },
  "/api/staff/reviews/{id}/reply": {
    put: {
      tags: ["Reviews — Staff"], security: bearerSecurity,
      description: protectedDescription("REVIEW_UPDATE", "Sets or removes (reply: null) the hotel's public reply. Admin, manager and receptionist only."),
      parameters: [reviewId], requestBody: jsonBody("ReviewReplyRequest", { reply: "Cảm ơn quý khách đã lưu trú." }),
      responses: responses({ data: ref("StaffReview"), errors: [400, 401, 403, 404, 500] }),
    },
  },
  "/api/reviews": {
    get: { tags: ["Reviews — Customer"], security: bearerSecurity, description: protectedDescription("REVIEW_READ", "Returns only Reviews owned through the current Customer identity."), parameters: pagination, responses: {
      200: topLevelPaginatedResponse(ref("OwnedReview")), 400: errorResponse("Invalid pagination"), 401: errorResponse("Unauthenticated"), 403: errorResponse("Customer identity required"), 500: errorResponse("Internal server error"),
    } },
  },
  "/api/reviews/{id}": {
    get: { tags: ["Reviews — Customer"], security: bearerSecurity, description: protectedDescription("REVIEW_READ", "Cross-owner and missing Reviews both return 404."), parameters: [reviewId], responses: responses({ data: ref("OwnedReview"), errors: ownedErrors }) },
  },
};
