import { bearerSecurity, errorResponse, idParameter, jsonBody, limitParameter, pageParameter, protectedDescription, qParameter, responses } from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const errors = (entries) => Object.fromEntries(entries.map(([status, description]) => [status, errorResponse(description)]));
const auth = [[401, "Unauthenticated"], [403, "Missing permission"], [500, "Internal server error"]];
const type = { type: "string", enum: ["HOUSEKEEPING", "AMENITY", "MAINTENANCE", "FOOD", "OTHER"] };
const status = { type: "string", enum: ["OPEN", "IN_PROGRESS", "DONE", "CANCELLED"] };
const bookingId = idParameter("id", "Booking identifier.");

export const guestRequestSchemas = {
  GuestRequest: {
    type: "object",
    properties: {
      id: { type: "integer" }, code: { type: "string", example: "YC-0012" }, bookingId: { type: "integer" }, bookingCode: { type: "string", nullable: true },
      guestName: { type: "string", nullable: true }, guestPhone: { type: "string", nullable: true },
      room: { type: "object", nullable: true, properties: { id: { type: "integer" }, name: { type: "string" } } },
      type, content: { type: "string" }, status, source: { type: "string", enum: ["GUEST", "STAFF"] }, note: { type: "string", nullable: true },
      handledBy: { type: "object", nullable: true, properties: { id: { type: "integer" }, fullName: { type: "string" } } },
      resolvedAt: { type: "string", format: "date-time", nullable: true }, createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" },
    },
  },
  GuestRequestCreateRequest: { type: "object", required: ["type", "content"], properties: { type, content: { type: "string", maxLength: 500 } } },
  StaffGuestRequestCreateRequest: { type: "object", required: ["bookingId", "type", "content"], properties: { bookingId: { type: "integer", minimum: 1 }, type, content: { type: "string", maxLength: 500 } } },
  GuestRequestUpdateRequest: { type: "object", minProperties: 1, properties: { status, note: { type: "string", maxLength: 255, nullable: true } } },
};

const customerTag = ["Customer - Guest requests"];
const staffTag = ["Staff - Guest requests"];

export const guestRequestPaths = {
  "/api/bookings/{id}/requests": {
    get: { tags: customerTag, security: bearerSecurity, description: "Requests on the caller's own booking, newest first.", parameters: [bookingId], responses: { 200: responses({ data: { type: "array", items: ref("GuestRequest") } })[200], ...errors([[400, "Invalid id"], [401, "Unauthenticated"], [404, "Booking not found"], [500, "Internal server error"]]) } },
    post: { tags: customerTag, security: bearerSecurity, description: "Only while the booking is CHECKED_IN.", parameters: [bookingId], requestBody: jsonBody("GuestRequestCreateRequest", { type: "AMENITY", content: "Thêm 2 khăn tắm" }), responses: { 201: responses({ success: 201, data: ref("GuestRequest") })[201], ...errors([[400, "Invalid body"], [401, "Unauthenticated"], [404, "Booking not found"], [409, "Booking is not in stay"], [500, "Internal server error"]]) } },
  },
  "/api/bookings/{id}/requests/{requestId}/cancel": {
    patch: { tags: customerTag, security: bearerSecurity, description: "Withdraws an OPEN request.", parameters: [bookingId, idParameter("requestId", "Guest request identifier.")], responses: { 200: responses({ data: ref("GuestRequest") })[200], ...errors([[400, "Invalid id"], [401, "Unauthenticated"], [404, "Request not found"], [409, "Request already handled"], [500, "Internal server error"]]) } },
  },
  "/api/staff/guest-requests": {
    get: {
      tags: staffTag, security: bearerSecurity, description: protectedDescription("GUEST_REQUEST_READ", "Newest first. status=ACTIVE means OPEN or IN_PROGRESS. data.summary counts requests by status."),
      parameters: [pageParameter, limitParameter(20), qParameter("Searches content, booking code, guest name or room."), { name: "status", in: "query", schema: { type: "string", enum: ["ACTIVE", ...status.enum] } }, { name: "type", in: "query", schema: type }],
      responses: { 200: responses({ data: { type: "object", properties: { items: { type: "array", items: ref("GuestRequest") }, summary: { type: "object", additionalProperties: { type: "integer" } } } } })[200], ...errors([[400, "Invalid filter or pagination"], ...auth]) },
    },
    post: { tags: staffTag, security: bearerSecurity, description: protectedDescription("GUEST_REQUEST_CREATE", "Logs a request made by phone or at the desk; the booking must be CHECKED_IN."), requestBody: jsonBody("StaffGuestRequestCreateRequest", { bookingId: 1, type: "HOUSEKEEPING", content: "Dọn phòng lúc 15:00" }), responses: { 201: responses({ success: 201, data: ref("GuestRequest") })[201], ...errors([[400, "Invalid body"], [404, "Booking not found"], [409, "Booking is not in stay"], ...auth]) } },
  },
  "/api/staff/guest-requests/{id}": {
    patch: { tags: staffTag, security: bearerSecurity, description: protectedDescription("GUEST_REQUEST_UPDATE", "OPEN → IN_PROGRESS, DONE or CANCELLED; IN_PROGRESS → DONE or CANCELLED. DONE and CANCELLED are final."), parameters: [idParameter("id", "Guest request identifier.")], requestBody: jsonBody("GuestRequestUpdateRequest", { status: "DONE", note: "Đã mang khăn lên phòng 301" }), responses: { 200: responses({ data: ref("GuestRequest") })[200], ...errors([[400, "Invalid body"], [404, "Request not found"], [409, "Status change not allowed"], ...auth]) } },
  },
};
