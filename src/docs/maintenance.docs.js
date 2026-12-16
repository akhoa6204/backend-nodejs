import { bearerSecurity, errorResponse, idParameter, jsonBody, limitParameter, pageParameter, protectedDescription, qParameter, responses, topLevelPaginatedResponse } from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const id = idParameter("id", "Maintenance ticket identifier.");
const errors = (entries) => Object.fromEntries(entries.map(([status, description]) => [status, errorResponse(description)]));
const auth = [[401, "Unauthenticated"], [403, "Missing permission"], [500, "Internal server error"]];
const priority = { type: "string", enum: ["LOW", "MEDIUM", "HIGH"] };
const status = { type: "string", enum: ["OPEN", "IN_PROGRESS", "WAITING_PARTS", "DONE", "CANCELLED"] };

export const maintenanceSchemas = {
  MaintenanceTicket: {
    type: "object",
    properties: {
      id: { type: "integer" }, code: { type: "string", example: "BT-0412" }, scope: { type: "string", enum: ["ROOM", "COMMON"] },
      room: { type: "object", nullable: true, properties: { id: { type: "integer" }, name: { type: "string" }, status: { type: "string" }, roomType: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" } } } } },
      location: { type: "string", nullable: true }, category: { type: "string" }, description: { type: "string" },
      priority, status, vendor: { type: "string", nullable: true }, note: { type: "string", nullable: true }, blocksRoom: { type: "boolean" },
      expectedDoneAt: { type: "string", format: "date-time", nullable: true }, resolvedAt: { type: "string", format: "date-time", nullable: true },
      reportedById: { type: "integer", nullable: true }, createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" },
    },
  },
  MaintenanceCreateRequest: {
    type: "object", required: ["category", "description"], additionalProperties: false,
    properties: {
      roomId: { type: "integer", minimum: 1, nullable: true }, location: { type: "string", maxLength: 120, nullable: true, description: "Common area, used when roomId is absent." },
      category: { type: "string", maxLength: 60 }, description: { type: "string", maxLength: 2000 }, priority,
      blocksRoom: { type: "boolean", default: false, description: "Take the room out of service until reopen-room." },
      vendor: { type: "string", nullable: true }, expectedDoneAt: { type: "string", format: "date-time", nullable: true },
    },
  },
  MaintenanceUpdateRequest: {
    type: "object", additionalProperties: false, minProperties: 1,
    properties: { status, priority, vendor: { type: "string", nullable: true }, note: { type: "string", nullable: true }, expectedDoneAt: { type: "string", format: "date-time", nullable: true } },
  },
  MaintenanceReopenRequest: {
    type: "object", required: ["equipmentTested", "roomCleaned"], additionalProperties: false,
    properties: { equipmentTested: { type: "boolean", enum: [true] }, roomCleaned: { type: "boolean", enum: [true] } },
  },
  MaintenanceSummary: {
    type: "object",
    properties: {
      open: { type: "integer" }, highOpen: { type: "integer" }, unassigned: { type: "integer" }, lastSevenDays: { type: "integer" },
      averageResolveHours: { type: "number", nullable: true, description: "Tickets resolved this month." },
      outOfServiceRooms: { type: "array", items: { type: "object" } },
    },
  },
};

const tag = ["Staff - Maintenance"];

export const maintenancePaths = {
  "/api/staff/maintenance": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("MAINTENANCE_READ", "Newest first. status=ACTIVE means OPEN, IN_PROGRESS or WAITING_PARTS."),
      parameters: [pageParameter, limitParameter(20), qParameter("Searches description, location, vendor, category or room name."),
        { name: "status", in: "query", schema: { type: "string", enum: ["ACTIVE", ...status.enum] } },
        { name: "scope", in: "query", schema: { type: "string", enum: ["ROOM", "COMMON"] } }],
      responses: { 200: topLevelPaginatedResponse(ref("MaintenanceTicket")), ...errors([[400, "Invalid filter or pagination"], ...auth]) },
    },
    post: {
      tags: tag, security: bearerSecurity, description: protectedDescription("MAINTENANCE_CREATE", "Needs roomId or location. blocksRoom sets the room OUT_OF_SERVICE; refused while a guest is in the room."),
      requestBody: jsonBody("MaintenanceCreateRequest", { roomId: 1, category: "Air conditioning", description: "Noisy, leaking", priority: "HIGH", blocksRoom: true }),
      responses: { 201: responses({ success: 201, data: ref("MaintenanceTicket") })[201], ...errors([[400, "Invalid body"], [404, "Room not found"], [409, "Room is occupied"], ...auth]) },
    },
  },
  "/api/staff/maintenance/summary": {
    get: { tags: tag, security: bearerSecurity, description: protectedDescription("MAINTENANCE_READ"), responses: { 200: responses({ data: ref("MaintenanceSummary") })[200], ...errors(auth) } },
  },
  "/api/staff/maintenance/{id}": {
    patch: {
      tags: tag, security: bearerSecurity, description: protectedDescription("MAINTENANCE_UPDATE", "Closed tickets only accept a note. A room-blocking ticket is finished through reopen-room; cancelling it puts the room back as VACANT_DIRTY."),
      parameters: [id], requestBody: jsonBody("MaintenanceUpdateRequest", { status: "IN_PROGRESS", vendor: "Song Han HVAC" }),
      responses: { 200: responses({ data: ref("MaintenanceTicket") })[200], ...errors([[400, "Invalid body"], [404, "Ticket not found"], [409, "Ticket closed or must use reopen-room"], ...auth]) },
    },
  },
  "/api/staff/maintenance/{id}/reopen-room": {
    post: {
      tags: tag, security: bearerSecurity, description: protectedDescription("MAINTENANCE_UPDATE", "Closes a room-blocking ticket after both checks; the room becomes VACANT_CLEAN unless another active ticket still blocks it."),
      parameters: [id], requestBody: jsonBody("MaintenanceReopenRequest", { equipmentTested: true, roomCleaned: true }),
      responses: { 200: responses({ data: ref("MaintenanceTicket") })[200], ...errors([[400, "Checks not confirmed"], [404, "Ticket not found"], [409, "Ticket closed or not blocking"], ...auth]) },
    },
  },
};
