import { AppError } from "../utils/app-error.js";

export const MAINTENANCE_PRIORITIES = Object.freeze(["LOW", "MEDIUM", "HIGH"]);
export const MAINTENANCE_STATUSES = Object.freeze(["OPEN", "IN_PROGRESS", "WAITING_PARTS", "DONE", "CANCELLED"]);
export const OPEN_MAINTENANCE_STATUSES = Object.freeze(["OPEN", "IN_PROGRESS", "WAITING_PARTS"]);

const invalid = (message) => new AppError("INVALID_MAINTENANCE", message, 400);

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function text(value, field, { max, required = false } = {}) {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    if (required) throw invalid(`${field} is required`);
    return null;
  }
  if (typeof value !== "string") throw invalid(`${field} must be a string`);
  const trimmed = value.trim();
  if (max && trimmed.length > max) throw invalid(`${field} must be at most ${max} characters`);
  return trimmed;
}

function oneOf(value, field, options) {
  if (!options.includes(value)) throw invalid(`${field} must be one of ${options.join(", ")}`);
  return value;
}

function positiveId(value, field) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw invalid(`${field} must be a positive integer`);
  return id;
}

function optionalDateTime(value, field) {
  if (value == null || value === "") return null;
  const date = new Date(value);
  if (typeof value !== "string" || Number.isNaN(date.getTime())) throw invalid(`${field} must be an ISO date or date-time`);
  return date;
}

function rejectUnknown(body, allowed) {
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length) throw invalid(`Unknown field: ${unknown.join(", ")}`);
}

export function parseMaintenanceId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("INVALID_ID", "Ticket id must be a positive integer", 400);
  return id;
}

const CREATE_FIELDS = ["roomId", "location", "category", "description", "priority", "blocksRoom", "vendor", "expectedDoneAt"];

/** POST body: a room (roomId) or a common area (location), never neither. */
export function parseMaintenanceCreate(body) {
  if (!isPlainObject(body)) throw invalid("Request body must be an object");
  rejectUnknown(body, CREATE_FIELDS);
  const roomId = body.roomId == null || body.roomId === "" ? null : positiveId(body.roomId, "roomId");
  const location = text(body.location, "location", { max: 120 });
  if (!roomId && !location) throw invalid("roomId or location is required");
  const blocksRoom = body.blocksRoom === undefined ? false : body.blocksRoom;
  if (typeof blocksRoom !== "boolean") throw invalid("blocksRoom must be a boolean");
  if (blocksRoom && !roomId) throw invalid("blocksRoom needs a roomId");
  return {
    roomId,
    location: roomId ? null : location,
    category: text(body.category, "category", { max: 60, required: true }),
    description: text(body.description, "description", { max: 2000, required: true }),
    priority: body.priority === undefined ? "MEDIUM" : oneOf(body.priority, "priority", MAINTENANCE_PRIORITIES),
    blocksRoom,
    vendor: text(body.vendor, "vendor", { max: 120 }),
    expectedDoneAt: optionalDateTime(body.expectedDoneAt, "expectedDoneAt"),
  };
}

const UPDATE_FIELDS = ["status", "priority", "vendor", "note", "expectedDoneAt"];

export function parseMaintenanceUpdate(body) {
  if (!isPlainObject(body) || Object.keys(body).length === 0) throw invalid("Send at least one field to update");
  rejectUnknown(body, UPDATE_FIELDS);
  const patch = {};
  if ("status" in body) patch.status = oneOf(body.status, "status", MAINTENANCE_STATUSES);
  if ("priority" in body) patch.priority = oneOf(body.priority, "priority", MAINTENANCE_PRIORITIES);
  if ("vendor" in body) patch.vendor = text(body.vendor, "vendor", { max: 120 });
  if ("note" in body) patch.note = text(body.note, "note", { max: 255 });
  if ("expectedDoneAt" in body) patch.expectedDoneAt = optionalDateTime(body.expectedDoneAt, "expectedDoneAt");
  return patch;
}

/** Reopening a room needs both checks from the mockup to be confirmed. */
export function parseRoomReopen(body) {
  if (!isPlainObject(body)) throw invalid("Request body must be an object");
  rejectUnknown(body, ["equipmentTested", "roomCleaned"]);
  if (body.equipmentTested !== true || body.roomCleaned !== true)
    throw invalid("Confirm equipmentTested and roomCleaned before reopening the room");
  return { equipmentTested: true, roomCleaned: true };
}

export function parseMaintenanceListQuery(query = {}) {
  const status = query.status == null || query.status === ""
    ? null
    : query.status === "ACTIVE" ? "ACTIVE" : oneOf(query.status, "status", MAINTENANCE_STATUSES);
  const scope = query.scope == null || query.scope === "" ? null : oneOf(query.scope, "scope", ["ROOM", "COMMON"]);
  const q = typeof query.q === "string" && query.q.trim() ? query.q.trim() : null;
  return { status, scope, q };
}
