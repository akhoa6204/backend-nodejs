import { bearerSecurity, errorResponse, idParameter, jsonBody, limitParameter, pageParameter, protectedDescription, qParameter, responses, topLevelPaginatedResponse } from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const id = idParameter("id", "Guest profile identifier.");
const errors = (entries) => Object.fromEntries(entries.map(([status, description]) => [status, errorResponse(description)]));
const auth = [[401, "Unauthenticated"], [403, "Missing permission"], [500, "Internal server error"]];
const tags = { type: "array", items: { type: "string", enum: ["VIP", "CORPORATE", "BLACKLIST"] } };
const segment = { name: "segment", in: "query", schema: { type: "string", enum: ["ALL", "IN_HOUSE", "RETURNING", "VIP", "CORPORATE", "BLACKLIST"], default: "ALL" } };
const nullableString = (maxLength) => ({ type: "string", nullable: true, ...(maxLength ? { maxLength } : {}) });

const guestFields = {
  fullName: { type: "string", maxLength: 120 }, phone: nullableString(30), email: { type: "string", format: "email", nullable: true },
  idType: { type: "string", enum: ["CCCD", "PASSPORT"], nullable: true }, idNumber: nullableString(30),
  dob: { type: "string", format: "date", nullable: true }, nationality: nullableString(60), address: nullableString(255), tags, note: nullableString(2000),
};

export const guestSchemas = {
  BookingGuestProfile: { type: "object", nullable: true, properties: { id: { type: "integer" }, tags, vip: { type: "boolean" }, blacklisted: { type: "boolean" }, note: nullableString() } },
  GlobalSearchResult: { type: "object", properties: {
    bookings: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, bookingCode: { type: "string" }, guestName: { type: "string" }, phone: nullableString(), status: { type: "string" }, checkIn: { type: "string", format: "date-time" }, checkOut: { type: "string", format: "date-time" }, room: { type: "object", nullable: true }, guest: { $ref: "#/components/schemas/BookingGuestProfile" } } } },
    guests: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, fullName: { type: "string" }, phone: nullableString(), email: nullableString(), tags, vip: { type: "boolean" }, blacklisted: { type: "boolean" }, note: nullableString() } } },
    rooms: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, name: nullableString(), floor: { type: "integer", nullable: true }, status: { type: "string" }, roomType: nullableString() } } },
    invoices: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, invoiceCode: { type: "string" }, status: { type: "string" }, bookingId: { type: "integer" }, bookingCode: nullableString(), guestName: nullableString() } } },
  } },
  GuestStats: {
    type: "object",
    properties: {
      stays: { type: "integer", description: "Bookings except cancelled and no-show." }, nights: { type: "integer" },
      totalSpend: { type: "number" }, averageSpend: { type: "number" },
      firstStayAt: { type: "string", format: "date-time", nullable: true }, lastStayAt: { type: "string", format: "date-time", nullable: true },
      inHouse: { type: "boolean" }, returning: { type: "boolean", description: "Two or more stays." },
      averageRating: { type: "number", nullable: true }, reviewCount: { type: "integer" },
      latest: { type: "object", properties: { type: { type: "string", enum: ["IN_HOUSE", "ARRIVING", "LAST_STAY", "NONE"] }, date: { type: "string", format: "date-time", nullable: true }, room: { type: "string", nullable: true } } },
    },
  },
  Guest: {
    type: "object",
    properties: { id: { type: "integer" }, ...guestFields, createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" }, stats: ref("GuestStats") },
  },
  GuestDetail: {
    allOf: [ref("Guest"), {
      type: "object",
      properties: {
        preferredSource: { type: "string", enum: ["WEBSITE", "FRONT_DESK"], nullable: true },
        bookings: { type: "array", items: { type: "object" } },
        reviews: { type: "array", items: { type: "object" } },
      },
    }],
  },
  GuestCreateRequest: { type: "object", required: ["fullName"], additionalProperties: false, description: "Needs phone or email.", properties: guestFields },
  GuestUpdateRequest: { type: "object", additionalProperties: false, minProperties: 1, properties: guestFields },
  GuestSummary: {
    type: "object",
    properties: {
      total: { type: "integer" }, returningRate: { type: "number", description: "Percent of guests with a stay who came back." },
      newThisMonth: { type: "integer" }, inHouse: { type: "integer" }, segments: { type: "object", additionalProperties: { type: "integer" } },
    },
  },
};

const tag = ["Staff - Guests"];

export const guestPaths = {
  "/api/staff/guests": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("GUEST_READ", "Guests seen on bookings get a profile automatically. In-house guests first, then arrivals, then latest activity."),
      parameters: [pageParameter, limitParameter(20), qParameter("Searches name, email or phone digits."), segment],
      responses: { 200: topLevelPaginatedResponse(ref("Guest")), ...errors([[400, "Invalid filter or pagination"], ...auth]) },
    },
    post: {
      tags: tag, security: bearerSecurity, description: protectedDescription("GUEST_CREATE", "Refused with 409 and details.existing when the phone or email already has a profile."),
      requestBody: jsonBody("GuestCreateRequest", { fullName: "Lê Văn Hùng", phone: "0905 123 456", email: "hung.le@gmail.com", tags: ["VIP"] }),
      responses: { 201: responses({ success: 201, data: ref("GuestDetail") })[201], ...errors([[400, "Invalid body"], [409, "Guest already exists"], ...auth]) },
    },
  },
  "/api/staff/guests/by-booking/{bookingId}": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("GUEST_READ", "Guest profile behind a booking (phone first, then email): tags, VIP and blacklist flags, front-desk note. null when none matches."),
      parameters: [{ ...idParameter("bookingId", "Booking identifier."), example: 1 }],
      responses: { 200: responses({ data: ref("BookingGuestProfile") })[200], ...errors([[400, "Invalid id"], [404, "Booking not found"], ...auth]) },
    },
  },
  "/api/staff/search": {
    get: {
      tags: ["Staff - Search"], security: bearerSecurity,
      description: "Requires one of BOOKING_READ, GUEST_READ, ROOM_READ, INVOICE_READ; each section is filled only when the role can read it. Up to 6 results per section.",
      parameters: [{ name: "q", in: "query", required: true, schema: { type: "string", minLength: 2, maxLength: 100 }, description: "Booking or invoice code, guest name, phone digits, email, room name or ID number." }],
      responses: { 200: responses({ data: ref("GlobalSearchResult") })[200], ...errors([[400, "Query too short or too long"], ...auth]) },
    },
  },
  "/api/staff/guests/summary": {
    get: { tags: tag, security: bearerSecurity, description: protectedDescription("GUEST_READ"), responses: { 200: responses({ data: ref("GuestSummary") })[200], ...errors(auth) } },
  },
  "/api/staff/guests/lookup": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("GUEST_READ", "Finds a profile with the same phone or email, for the add-guest warning."),
      parameters: [{ name: "phone", in: "query", schema: { type: "string" } }, { name: "email", in: "query", schema: { type: "string" } }, { name: "excludeId", in: "query", schema: { type: "integer" } }],
      responses: { 200: responses({ data: { type: "object", properties: { match: { type: "object", nullable: true } } } })[200], ...errors([[400, "phone or email is required"], ...auth]) },
    },
  },
  "/api/staff/guests/export": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("GUEST_READ", "CSV with a UTF-8 BOM, same filters as the list."),
      parameters: [qParameter("Searches name, email or phone digits."), segment],
      responses: { 200: { description: "CSV file", content: { "text/csv": { schema: { type: "string" } } } }, ...errors([[400, "Invalid filter"], ...auth]) },
    },
  },
  "/api/staff/guests/{id}": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("GUEST_READ", "Profile, stats, booking history and reviews."),
      parameters: [id], responses: { 200: responses({ data: ref("GuestDetail") })[200], ...errors([[400, "Invalid id"], [404, "Guest not found"], ...auth]) },
    },
    patch: {
      tags: tag, security: bearerSecurity, description: protectedDescription("GUEST_UPDATE"),
      parameters: [id], requestBody: jsonBody("GuestUpdateRequest", { tags: ["VIP"], note: "Thích phòng tầng cao" }),
      responses: { 200: responses({ data: ref("GuestDetail") })[200], ...errors([[400, "Invalid body"], [404, "Guest not found"], [409, "Phone or email belongs to another guest"], ...auth]) },
    },
  },
};
