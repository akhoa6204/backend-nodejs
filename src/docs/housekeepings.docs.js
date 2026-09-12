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

export const housekeepingPaths = {
  "/api/staff/housekeepings": collectionOperations(),
  "/api/staff/housekeepings/me": mineOperation(),
  "/api/staff/housekeepings/{id}": detailOperations(),
};
