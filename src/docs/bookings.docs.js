import { bearerSecurity, errorResponse, idParameter, jsonBody, limitParameter, optionalBearerSecurity, pageParameter, protectedDescription, qParameter, responses, topLevelPaginatedResponse } from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const id = idParameter("id", "Booking identifier.");
const statusParameter = { name: "status", in: "query", required: false, description: "Exact canonical Booking status.", schema: ref("BookingStatus"), example: "OVERDUE" };
const errors = (entries) => Object.fromEntries(entries.map(([status, description]) => [status, errorResponse(description)]));
const ok = () => responses({ data: ref("BookingResponse") })[200];
const created = () => responses({ success: 201, data: ref("BookingResponse") })[201];

const createProperties = {
  roomId: { type: "integer", minimum: 1 },
  customerId: { type: "integer", minimum: 1, nullable: true, description: "Java-compatible User identifier. Anonymous callers cannot supply it; authenticated customers may only supply their own identifier." },
  staffId: { type: "integer", minimum: 1, nullable: true, description: "Staff creation only. If supplied, it must identify the authenticated staff User." },
  checkInDate: { type: "string", format: "date" },
  checkOutDate: { type: "string", format: "date" },
  estimatedArrivalTime: { type: "string", format: "time", nullable: true, example: "14:30:00" },
  bookingForSomeoneElse: { type: "boolean", default: false },
  guestName: { type: "string", minLength: 1 },
  guestPhone: { type: "string", pattern: "^[0-9]{10}$" },
  guestEmail: { type: "string", format: "email", nullable: true },
  promotionCode: { type: "string", nullable: true },
  locale: { type: "string", enum: ["VI", "EN"], default: "VI" },
};
const guestCountProperties = {
  adults: { type: "integer", minimum: 1, maximum: 10, default: 1 },
  children: { type: "integer", minimum: 0, maximum: 10, default: 0 },
  childAges: { type: "array", items: { type: "integer", minimum: 0, maximum: 17 }, description: "One age per child. Children under bookingPolicy.children.freeUnderAge do not count toward room capacity." },
  extraBeds: { type: "integer", minimum: 0, maximum: 2, default: 0, description: "Each bed adds bookingPolicy.extraBedPrice per night as a FEE line. Capacity = room type capacity + extra beds." },
};
const staffOnlyCreateProperties = {
  source: { type: "string", enum: ["WEBSITE", "PHONE", "EMAIL", "WALK_IN", "OTHER"], description: "Defaults to PHONE for staff bookings." },
  walkIn: { type: "boolean", description: "Walk-in: check-in must be today. The whole stay is paid with paymentMethod, then the booking is confirmed and checked in in one step." },
  paymentMethod: { type: "string", enum: ["CASH", "CARD", "TRANSFER"], default: "CASH" },
};
const createRequired = ["roomId", "checkInDate", "checkOutDate", "guestName", "guestPhone"];

export const bookingSchemas = {
  BookingUserShort: { type: "object", required: ["id", "fullName", "email", "roleName", "active"], properties: { id: { type: "integer" }, fullName: { type: "string" }, email: { type: "string", format: "email" }, phone: { type: "string", nullable: true }, roleName: { type: "string" }, active: { type: "boolean" } } },
  BookingCancelReason: { type: "object", required: ["id", "bookingId", "reason", "staffCancel", "createdAt", "updatedAt"], properties: { id: { type: "integer" }, bookingId: { type: "integer" }, reason: { type: "string" }, staffCancel: { type: "boolean" }, cancelledBy: ref("BookingUserShort"), createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" } } },
  BookingResponse: {
    type: "object",
    required: ["id", "bookingCode", "room", "checkInDate", "checkOutDate", "status", "bookingForSomeoneElse", "guestName", "guestPhone", "refundable", "inspected", "hasReview"],
    properties: {
      id: { type: "integer" }, bookingCode: { type: "string" }, invoiceId: { type: "integer" }, room: ref("Room"),
      staff: ref("BookingUserShort"), customer: ref("BookingUserShort"),
      checkInDate: { type: "string", format: "date" }, checkOutDate: { type: "string", format: "date" }, estimatedArrivalTime: { type: "string", format: "time", example: "14:30:00" },
      bookingForSomeoneElse: { type: "boolean" }, guestName: { type: "string" }, guestPhone: { type: "string" }, guestEmail: { type: "string", format: "email" }, status: ref("BookingStatus"), refundable: { type: "boolean" },
      inspected: { type: "boolean" }, inspectionTaskId: { type: "integer" }, finalAmount: { type: "number" }, remainingAmount: { type: "number", description: "Customer obligation still unpaid; successful refunds do not increase it." }, roomAmount: { type: "number" }, roomDiscountAmount: { type: "number" }, roomFinalAmount: { type: "number" }, depositPaidAmount: { type: "number" }, roomPaymentPaidAmount: { type: "number" }, hasReview: { type: "boolean" }, cancelReason: ref("BookingCancelReason"),
    },
    description: "Java BookingResponse business fields. Optional object and financial fields are omitted when their source is absent, matching NON_NULL serialization.",
  },
  Booking: ref("BookingResponse"),
  BookingCreateRequest: { type: "object", required: createRequired, additionalProperties: false, properties: { ...Object.fromEntries(Object.entries(createProperties).filter(([name]) => name !== "staffId")), ...guestCountProperties } },
  StaffBookingCreateRequest: { type: "object", required: createRequired, additionalProperties: false, properties: { ...createProperties, ...guestCountProperties, ...staffOnlyCreateProperties } },
  AdminBookingCreateRequest: ref("StaffBookingCreateRequest"),
  BookingCancelRequest: { type: "object", required: ["reason"], additionalProperties: false, properties: { reason: { type: "string", minLength: 1 } } },
  BookingReassignmentRequest: { type: "object", required: ["roomId"], additionalProperties: false, properties: { roomId: { type: "integer", minimum: 1, description: "The only field accepted by generic staff Booking PATCH." } } },
  AdminBookingPatchRequest: ref("BookingReassignmentRequest"),
  RoomCalendar: {
    type: "object",
    required: ["from", "to", "rooms", "bookings", "freeByDay"],
    properties: {
      from: { type: "string", format: "date" }, to: { type: "string", format: "date", description: "Exclusive." },
      rooms: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, name: { type: "string", nullable: true }, status: { type: "string" }, roomType: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } } } } },
      bookings: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, bookingCode: { type: "string" }, roomId: { type: "integer" }, guestName: { type: "string" }, checkInDate: { type: "string", format: "date" }, checkOutDate: { type: "string", format: "date" }, status: ref("BookingStatus") } } },
      freeByDay: { type: "array", items: { type: "object", properties: { date: { type: "string", format: "date" }, free: { type: "integer" } } } },
    },
  },
  StayExtensionRequest: { type: "object", required: ["checkOut"], additionalProperties: false, properties: { checkOut: { type: "string", format: "date", description: "New check-out date, after the current one and at most 30 nights later." }, roomId: { type: "integer", minimum: 1, nullable: true, description: "Move to this same-type room when the current room is booked for the extra nights." } } },
  StayExtensionPreview: {
    type: "object",
    required: ["bookingId", "roomId", "currentCheckOutDate", "newCheckOutDate", "extraNights", "unitPrice", "amount", "currentRoomAvailable", "conflict", "alternatives"],
    properties: {
      bookingId: { type: "integer" }, roomId: { type: "integer" },
      currentCheckOutDate: { type: "string", format: "date" }, newCheckOutDate: { type: "string", format: "date" },
      extraNights: { type: "integer" }, unitPrice: { type: "number" }, amount: { type: "number", description: "unitPrice x extraNights, before taxes and fees." },
      currentRoomAvailable: { type: "boolean" },
      conflict: { type: "object", nullable: true, properties: { bookingCode: { type: "string" }, guestName: { type: "string" }, checkInDate: { type: "string", format: "date" } } },
      alternatives: { type: "array", description: "Same-type VACANT_CLEAN rooms free from today until the new check-out. Empty when the current room is available.", items: { type: "object", properties: { id: { type: "integer" }, name: { type: "string", nullable: true }, status: { type: "string" } } } },
    },
  },
  BookingCreated: ref("BookingResponse"),
  AdminBookingCreated: ref("BookingResponse"),
};

const createErrors = errors([[400, "Invalid fields, dates, guest data, Room state, or Promotion"], [401, "Invalid optional Bearer token"], [403, "Untrusted customer/staff attribution"], [404, "Room, RoomType, Customer, or Staff not found"], [409, "Room overlap, duplicate code, or exhausted Promotion quota"], [500, "Internal server error"]]);
const staffCreateErrors = errors([[400, "Invalid fields, dates, guest data, Room state, or Promotion"], [401, "Unauthenticated"], [403, "Missing BOOKING_CREATE or invalid identity attribution"], [404, "Room, RoomType, Customer, or Staff not found"], [409, "Room overlap, duplicate code, or exhausted Promotion quota"], [500, "Internal server error"]]);
const staffMutationErrors = (domain400, conflict) => ({
  ...errors([[400, domain400], [401, "Unauthenticated"], [403, "Missing BOOKING_UPDATE"], [404, "Booking or required related resource not found"], [500, "Internal server error"]]),
  ...(conflict ? { 409: errorResponse(conflict) } : {}),
});

const staffCollection = {
  get: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_READ", "Excludes NO_SHOW unless an exact status filter is supplied. OVERDUE remains visible."), parameters: [pageParameter, limitParameter(10), qParameter("Searches Booking code or guest name."), statusParameter], responses: { 200: topLevelPaginatedResponse(ref("BookingResponse")), ...errors([[400, "Invalid Booking status filter"], [401, "Unauthenticated"], [403, "Missing BOOKING_READ"], [500, "Internal server error"]]) } },
  post: { tags: ["Bookings — Staff"], security: bearerSecurity, description: `${protectedDescription("BOOKING_CREATE")} Staff attribution is derived from the authenticated User.`, requestBody: jsonBody("StaffBookingCreateRequest"), responses: { 201: created(), ...staffCreateErrors } },
};
const staffDetail = {
  get: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_READ", "NO_SHOW records return not found."), parameters: [id], responses: { 200: ok(), ...errors([[400, "Invalid Booking ID"], [401, "Unauthenticated"], [403, "Missing BOOKING_READ"], [404, "Booking not found"], [500, "Internal server error"]]) } },
  patch: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "Reassigns only PENDING, CONFIRMED, or CHECKED_IN. Target must be active VACANT_CLEAN with active RoomType and no blocking overlap. Checked-in reassignment dirties/cleans the old Room and occupies the target."), parameters: [id], requestBody: jsonBody("BookingReassignmentRequest", { roomId: 2 }), responses: { 200: ok(), ...staffMutationErrors("Invalid ID/body, unchanged Room, invalid lifecycle, inactive Room/RoomType, or duplicate cleaning task", "Target Room is not VACANT_CLEAN or has a blocking overlap") } },
};
const staffConfirm = { patch: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "PENDING becomes CONFIRMED only with any authoritative SUCCESS Payment; CONFIRMED is idempotent."), parameters: [id], responses: { 200: ok(), ...staffMutationErrors("Invalid ID/status or no SUCCESS Payment") } } };
const staffCheckIn = { patch: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "CONFIRMED or OVERDUE becomes CHECKED_IN only when successful DEPOSIT + ROOM_PAYMENT covers ROOM items minus Invoice discount. Room becomes OCCUPIED_CLEAN."), parameters: [id], responses: { 200: ok(), ...staffMutationErrors("Invalid ID/status or insufficient eligible Room payment") } } };
const staffCheckOut = { patch: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "CHECKED_IN becomes CHECKED_OUT only with a DONE inspection and fully paid Invoice. Invoice becomes DONE, Room VACANT_DIRTY, and one PENDING CLEANING task is created."), parameters: [id], responses: { 200: ok(), ...staffMutationErrors("Invalid ID/status, inspection incomplete, Invoice underpaid, or duplicate cleaning task") } } };
const staffCancel = { patch: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "Cancels PENDING, CONFIRMED, or OVERDUE and attributes the reason to the authenticated staff User. Invoice becomes CANCELLED; quota and history remain unchanged. Inside the free-cancellation window everything paid is refunded; later, at most `lateCancellationMaxNights` nights are kept and the rest is refunded."), parameters: [id], requestBody: jsonBody("BookingCancelRequest", { reason: "Hotel operation" }), responses: { 200: ok(), ...staffMutationErrors("Invalid ID, blank reason, repeated cancellation, or invalid lifecycle state") } } };
const checkOutQuery = { name: "checkOut", in: "query", required: true, description: "Requested new check-out date.", schema: { type: "string", format: "date" }, example: "2026-12-15" };
const staffExtensionPreview = { get: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_READ", "Checks a stay extension for a CHECKED_IN booking: extra nights, room price, whether the current room is free, and same-type rooms to move to if it is not."), parameters: [id, checkOutQuery], responses: { 200: responses({ data: ref("StayExtensionPreview") })[200], ...errors([[400, "Invalid ID/date or booking is not CHECKED_IN"], [401, "Unauthenticated"], [403, "Missing BOOKING_READ"], [404, "Booking not found"], [500, "Internal server error"]]) } } };
const staffExtend = { patch: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "Extends a CHECKED_IN stay to a later check-out and adds the extra nights to the invoice as a ROOM item. With roomId, the guest moves now to that same-type room (old room becomes VACANT_DIRTY with a cleaning task)."), parameters: [id], requestBody: jsonBody("StayExtensionRequest", { checkOut: "2026-12-15" }), responses: { 200: ok(), ...staffMutationErrors("Invalid ID/body/date, booking not CHECKED_IN, or different room type", "Current or target room is booked for the extra nights, or the invoice is closed") } } };
const dateQuery = (name, description) => ({ name, in: "query", required: true, description, schema: { type: "string", format: "date" } });
const staffCalendar = { get: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_READ", "Room-by-day calendar: active rooms, stays overlapping [from, to) except NO_SHOW, and free rooms per night. At most 62 days."), parameters: [dateQuery("from", "First day shown."), dateQuery("to", "Day after the last day shown."), { name: "roomTypeId", in: "query", required: false, schema: { type: "integer", minimum: 1 } }], responses: { 200: responses({ data: ref("RoomCalendar") })[200], ...errors([[400, "Invalid range or roomTypeId"], [401, "Unauthenticated"], [403, "Missing BOOKING_READ"], [500, "Internal server error"]]) } } };
const staffNoShow = { patch: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "Manually resolves OVERDUE to NO_SHOW. Paid money above `lateCancellationMaxNights` nights is queued for refund; no Room, Housekeeping, email, or socket side effects. Also requires ADMIN, MANAGER, or RECEPTIONIST role."), parameters: [id], responses: { 200: ok(), ...staffMutationErrors("Invalid ID or Booking is not OVERDUE") } } };
const lateCheckOutResponse = { 200: { description: "OK", content: { "application/json": { schema: { type: "object", properties: { data: { type: "object", properties: { tier: { type: "string", enum: ["NONE", "PARTIAL", "FULL_NIGHT"] }, percent: { type: "number" }, nightlyRate: { type: "number" }, amount: { type: "number" }, checkOutAt: { type: "string", format: "date-time" }, feeUntil: { type: "string", format: "date-time" }, fullNightAt: { type: "string", format: "date-time" }, appliedItemId: { type: "integer", nullable: true }, appliedAmount: { type: "number" } } } } } } } } };
const staffLateCheckOut = {
  get: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_READ", "Late check-out fee if the guest checked out now: after the policy check-out time up to `lateCheckOut.fullNightAfter` the fee is `lateCheckOut.feePercent` of the average nightly room rate; after that it is one full night. Only on the planned check-out day."), parameters: [id], responses: { ...lateCheckOutResponse, ...errors([[400, "Invalid ID"], [401, "Unauthenticated"], [403, "Missing BOOKING_READ"], [404, "Booking or invoice not found"], [500, "Internal server error"]]) } },
  post: { tags: ["Bookings — Staff"], security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "Adds the late check-out fee to the invoice as a FEE item (updates it if already added) and recalculates the invoice. CHECKED_IN only."), parameters: [id], responses: { ...lateCheckOutResponse, ...staffMutationErrors("Invalid ID, booking not CHECKED_IN, or not late yet") } },
};

export const bookingPaths = {
  "/api/bookings": {
    get: { tags: ["Bookings — Customer/Public"], security: bearerSecurity, description: "Returns only Bookings owned by the authenticated customer and excludes NO_SHOW.", parameters: [pageParameter, limitParameter(10, 50), qParameter("Searches owned Booking code, guest name, phone, or email.")], responses: { 200: topLevelPaginatedResponse(ref("BookingResponse")), ...errors([[401, "Unauthenticated"], [404, "Customer not found"], [500, "Internal server error"]]) } },
    post: { tags: ["Bookings — Customer/Public"], security: optionalBearerSecurity, description: "Anonymous creation is allowed. Invalid supplied authentication fails; authenticated customer identity is derived from the token.", requestBody: jsonBody("BookingCreateRequest", { roomId: 1, guestName: "Guest", guestPhone: "0900000000", guestEmail: "guest@example.com", checkInDate: "2026-09-10", checkOutDate: "2026-09-12", estimatedArrivalTime: "14:30:00", bookingForSomeoneElse: false, locale: "VI" }), responses: { 201: created(), ...createErrors } },
  },
  "/api/bookings/{id}": { get: { tags: ["Bookings — Customer/Public"], security: bearerSecurity, description: "Owned Booking only; cross-customer and NO_SHOW records use the same not-found response.", parameters: [id], responses: { 200: ok(), ...errors([[400, "Invalid Booking ID"], [401, "Unauthenticated"], [404, "Customer or Booking not found"], [500, "Internal server error"]]) } } },
  "/api/bookings/{id}/cancel": { patch: { tags: ["Bookings — Customer/Public"], security: bearerSecurity, description: "Cancels an owned PENDING or CONFIRMED Booking. Repeated or terminal transitions fail. Invoice becomes CANCELLED; Room, Payments, Promotion quota and snapshots are unchanged.", parameters: [id], requestBody: jsonBody("BookingCancelRequest", { reason: "Plans changed" }), responses: { 200: ok(), ...errors([[400, "Invalid ID, blank reason, repeated cancellation, or invalid lifecycle state"], [401, "Unauthenticated"], [404, "Owned Booking or Invoice not found"], [500, "Internal server error"]]) } } },
  "/api/bookings/{id}/invoice": { get: { tags: ["Bookings — Customer/Public"], security: bearerSecurity, description: "Print-ready invoice (hotel header, guest, stay, lines, service charge, VAT, payments) of a Booking owned by the signed-in customer. NO_SHOW and other customers' bookings answer not found.", parameters: [id], responses: { 200: ok(), ...errors([[400, "Invalid Booking ID"], [401, "Unauthenticated"], [404, "Invoice not found"], [500, "Internal server error"]]) } } },
  "/api/staff/bookings": staffCollection,
  "/api/staff/bookings/calendar": staffCalendar,
  "/api/staff/bookings/{id}": staffDetail,
  "/api/staff/bookings/{id}/confirm": staffConfirm,
  "/api/staff/bookings/{id}/check-in": staffCheckIn,
  "/api/staff/bookings/{id}/check-out": staffCheckOut,
  "/api/staff/bookings/{id}/cancel": staffCancel,
  "/api/staff/bookings/{id}/no-show": staffNoShow,
  "/api/staff/bookings/{id}/extension": staffExtensionPreview,
  "/api/staff/bookings/{id}/extend": staffExtend,
  "/api/staff/bookings/{id}/late-checkout": staffLateCheckOut,
};
