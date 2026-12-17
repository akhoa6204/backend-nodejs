import {
  bearerSecurity, errorResponse, idParameter, jsonBody, limitParameter,
  pageParameter, protectedDescription, qParameter, responses, topLevelPaginatedResponse,
} from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const id = idParameter("id", "Housekeeping task identifier.");

export const housekeepingSchemas = {
  HousekeepingStaff: {
    type: "object", required: ["id", "fullName", "position"],
    properties: {
      id: { type: "integer", description: "Internal Node Staff.id." },
      fullName: { type: "string", nullable: true },
      position: { type: "string", enum: ["MANAGER", "RECEPTION", "HOUSEKEEPING"] },
    },
  },
  HousekeepingRoom: {
    type: "object", required: ["id", "name"],
    properties: { id: { type: "integer" }, name: { type: "string", nullable: true } },
  },
  Housekeeping: {
    type: "object",
    required: ["id", "bookingId", "roomId", "type", "status", "note", "staffId", "createdAt", "startedAt", "completedAt", "updatedAt", "room", "staff"],
    properties: {
      id: { type: "integer" }, bookingId: { type: "integer", nullable: true },
      roomId: { type: "integer" }, type: ref("HousekeepingType"), status: ref("HousekeepingStatus"),
      note: { type: "string", nullable: true },
      staffId: { type: "integer", nullable: true, description: "Node Staff.id, not User.id." },
      createdAt: { type: "string", format: "date-time" },
      startedAt: { type: "string", format: "date-time", nullable: true },
      completedAt: { type: "string", format: "date-time", nullable: true },
      updatedAt: { type: "string", format: "date-time" },
      room: ref("HousekeepingRoom"),
      staff: { allOf: [ref("HousekeepingStaff")], nullable: true },
    },
  },
  HousekeepingCreateRequest: {
    type: "object", additionalProperties: false, required: ["roomId", "type"],
    properties: {
      roomId: { type: "integer", minimum: 1 }, bookingId: { type: "integer", minimum: 1, nullable: true },
      type: ref("HousekeepingType"), note: { type: "string", nullable: true },
      staffId: { type: "integer", minimum: 1, nullable: true, description: "Eligible active HOUSEKEEPING Staff.id." },
    },
  },
  HousekeepingPatchRequest: {
    type: "object", additionalProperties: false,
    description: "Only status, note, and staffId are mutable. roomId, bookingId, type, and timestamps are immutable.",
    properties: {
      status: ref("HousekeepingStatus"), note: { type: "string", nullable: true },
      staffId: { type: "integer", minimum: 1, description: "Eligible active HOUSEKEEPING Staff.id." },
    },
  },
};

const filters = (mine = false) => [
  pageParameter, limitParameter(10),
  qParameter(mine ? "Searches Room name or task note." : "Searches Room name only."),
  { name: "status", in: "query", schema: ref("HousekeepingStatus") },
  { name: "bookingId", in: "query", schema: { type: "integer", minimum: 1 } },
];
const collectionOperations = () => ({
  get: {
    tags: ["Staff - Housekeeping"], security: bearerSecurity,
    description: protectedDescription("HOUSEKEEPING_TASK_READ", "Global task list for every role holding this permission. Results are never automatically self-scoped. q searches Room name only."),
    parameters: filters(),
    responses: { 200: topLevelPaginatedResponse(ref("Housekeeping")), 400: errorResponse("Invalid filters"), 401: errorResponse("Unauthenticated"), 403: errorResponse("Forbidden"), 500: errorResponse("Internal server error") },
  },
  post: {
    tags: ["Staff - Housekeeping"], security: bearerSecurity,
    description: protectedDescription("HOUSEKEEPING_TASK_CREATE", "Creates a PENDING task. Status and timestamps are server-owned."),
    requestBody: jsonBody("HousekeepingCreateRequest", { roomId: 1, type: "CLEANING", staffId: 1 }),
    responses: responses({ success: 201, data: ref("Housekeeping"), errors: [400, 401, 403, 404, 409, 500] }),
  },
});

const detailOperations = () => ({
  get: {
    tags: ["Staff - Housekeeping"], security: bearerSecurity,
    description: protectedDescription("HOUSEKEEPING_TASK_READ"), parameters: [id],
    responses: responses({ data: ref("Housekeeping"), errors: [400, 401, 403, 404, 500] }),
  },
  patch: {
    tags: ["Staff - Housekeeping"], security: bearerSecurity,
    description: protectedDescription("HOUSEKEEPING_TASK_UPDATE", "Canonical status values are PENDING, IN_PROGRESS, and COMPLETED. Identity fields are immutable."),
    parameters: [id], requestBody: jsonBody("HousekeepingPatchRequest", { status: "IN_PROGRESS" }),
    responses: responses({ data: ref("Housekeeping"), errors: [400, 401, 403, 404, 409, 500] }),
  },
});

const mineOperation = () => ({
  get: {
    tags: ["Staff - Housekeeping"], security: bearerSecurity,
    description: protectedDescription("HOUSEKEEPING_TASK_READ", "Returns only tasks assigned to the Staff record resolved from the authenticated User. Client parameters cannot override this identity. q searches Room name or task note."),
    parameters: filters(true),
    responses: { 200: topLevelPaginatedResponse(ref("Housekeeping")), 400: errorResponse("Invalid filters"), 401: errorResponse("Unauthenticated"), 403: errorResponse("Forbidden"), 404: errorResponse("Staff not found"), 500: errorResponse("Internal server error") },
  },
});

const inspectionTag = ["Staff - Housekeeping"];
const taskId = { name: "id", in: "path", required: true, description: "INSPECTION task id.", schema: { type: "integer", minimum: 1 }, example: 1 };
const itemId = { name: "itemId", in: "path", required: true, description: "Inspection item id.", schema: { type: "integer", minimum: 1 }, example: 1 };
const inspectionErrors = (extra = []) => Object.fromEntries([...extra, [401, "Unauthenticated"], [403, "Missing permission"], [404, "Task or item not found"], [500, "Internal server error"]].map(([code, text]) => [code, errorResponse(text)]));
const inspectionOk = { 200: { description: "Checklist with lines (category, label, status OK/USED/MISSING/DAMAGED/FOUND, quantity, price list entry, amount, waived, charged, photos) and totals." } };
const inspectionItemBody = { type: "object", required: ["category", "label"], properties: { id: { type: "integer", nullable: true }, category: { type: "string", enum: ["MINIBAR", "EQUIPMENT", "LINEN", "BATHROOM", "LOST_FOUND"] }, label: { type: "string", maxLength: 120 }, status: { type: "string", enum: ["OK", "USED", "MISSING", "DAMAGED", "FOUND"] }, quantity: { type: "integer", minimum: 0, maximum: 99 }, serviceId: { type: "integer", nullable: true }, note: { type: "string", nullable: true } } };

export const housekeepingPaths = {
  "/api/staff/housekeepings/{id}/inspection": {
    get: { tags: inspectionTag, security: bearerSecurity, description: protectedDescription("HOUSEKEEPING_TASK_READ", "Inspection checklist of an INSPECTION task. Before the first save it returns a template: active minibar items, then equipment, linen, bathroom and lost-item lines."), parameters: [taskId], responses: { ...inspectionOk, ...inspectionErrors([[400, "Not an inspection task"]]) } },
    put: { tags: inspectionTag, security: bearerSecurity, description: protectedDescription("HOUSEKEEPING_TASK_UPDATE", "Saves the whole checklist (max 60 lines). USED, MISSING and DAMAGED need a quantity. Lines already posted to the invoice stay unchanged; other saved lines left out are removed."), parameters: [taskId], requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["items"], properties: { items: { type: "array", items: inspectionItemBody } } } } } }, responses: { ...inspectionOk, ...inspectionErrors([[400, "Invalid line"]]) } },
  },
  "/api/staff/housekeepings/{id}/inspection/charge": {
    post: { tags: inspectionTag, security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "Adds every priced USED / MISSING / DAMAGED line that is not waived or already charged to the invoice (compensation lines are exempt from service charge and VAT). Booking must be CHECKED_IN."), parameters: [taskId], responses: { ...inspectionOk, ...inspectionErrors([[400, "Nothing to charge or booking not in house"]]) } },
  },
  "/api/staff/housekeepings/{id}/inspection/items/{itemId}/waiver": {
    patch: { tags: inspectionTag, security: bearerSecurity, description: protectedDescription("BOOKING_UPDATE", "Waives (or restores) the charge of one line. When bookingPolicy.waiverRequiresApproval is on, only ADMIN or MANAGER may do it."), parameters: [taskId, itemId], requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["waived"], properties: { waived: { type: "boolean" } } } } } }, responses: { ...inspectionOk, ...inspectionErrors([[400, "Invalid body or line already charged"]]) } },
  },
  "/api/staff/housekeepings/{id}/inspection/items/{itemId}/photos": {
    post: { tags: inspectionTag, security: bearerSecurity, description: protectedDescription("HOUSEKEEPING_TASK_UPDATE", "multipart/form-data, field photos: up to 3 JPG/PNG/WebP files (5 MB each) per line."), parameters: [taskId, itemId], requestBody: { required: true, content: { "multipart/form-data": { schema: { type: "object", required: ["photos"], properties: { photos: { type: "array", items: { type: "string", format: "binary" } } } } } } }, responses: { 201: { description: "Checklist with the new photos" }, ...inspectionErrors([[400, "No photo, wrong type or too many"], [502, "Upload failed"]]) } },
  },
  "/api/staff/housekeepings/{id}/inspection/items/{itemId}/photos/{photoId}": {
    delete: { tags: inspectionTag, security: bearerSecurity, description: protectedDescription("HOUSEKEEPING_TASK_UPDATE"), parameters: [taskId, itemId, { name: "photoId", in: "path", required: true, schema: { type: "integer", minimum: 1 }, example: 1 }], responses: { ...inspectionOk, ...inspectionErrors() } },
  },
  "/api/staff/housekeepings": collectionOperations(),
  "/api/staff/housekeepings/me": mineOperation(),
  "/api/staff/housekeepings/auto-assign": {
    post: { tags: ["Staff - Housekeeping"], security: bearerSecurity, description: protectedDescription("HOUSEKEEPING_TASK_CREATE", "Assigns every unassigned PENDING task due today or earlier to the housekeeping staff on shift now. Inspections first, least busy first, keeping a person on the same floor when loads are close. Returns { assigned, unassigned, staffOnShift, byStaff[] }."), responses: { 200: { description: "Assignment summary" }, 401: errorResponse("Unauthenticated"), 403: errorResponse("Forbidden"), 500: errorResponse("Internal server error") } },
  },
  "/api/staff/housekeepings/{id}": detailOperations(),
};
