const EXTERNAL_STATUSES = new Set(["PENDING", "IN_PROGRESS", "COMPLETED"]);
const TASK_TYPES = new Set(["CLEANING", "INSPECTION"]);
const UPDATE_FIELDS = new Set(["status", "note", "staffId"]);

export const HOUSEKEEPING_TASK_SELECT = Object.freeze({
  id: true,
  bookingId: true,
  roomId: true,
  type: true,
  status: true,
  note: true,
  staffId: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
  updatedAt: true,
  room: { select: { id: true, name: true } },
  staff: {
    select: {
      id: true,
      position: true,
      user: { select: { fullName: true } },
    },
  },
});

export class HousekeepingDomainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "HousekeepingDomainError";
    this.code = code;
  }
}

export function parseHousekeepingId(value, field = "id", { optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === "")) return null;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HousekeepingDomainError("INVALID_ID", `${field} must be a positive integer`);
  return id;
}

export function normalizeHousekeepingStatus(value, { optional = false } = {}) {
  if (optional && value === undefined) return undefined;
  if (typeof value !== "string" || !EXTERNAL_STATUSES.has(value))
    throw new HousekeepingDomainError("INVALID_STATUS", "Invalid housekeeping status");
  return value === "COMPLETED" ? "DONE" : value;
}

export function normalizeHousekeepingType(value) {
  if (typeof value !== "string" || !TASK_TYPES.has(value))
    throw new HousekeepingDomainError("INVALID_TYPE", "Invalid housekeeping task type");
  return value;
}

function normalizeNote(value, { optional = false } = {}) {
  if (optional && value === undefined) return undefined;
  if (value !== null && typeof value !== "string")
    throw new HousekeepingDomainError("INVALID_NOTE", "note must be a string or null");
  return value;
}

export function validateHousekeepingCreate(body = {}) {
  const allowed = new Set(["roomId", "bookingId", "type", "note", "staffId"]);
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new HousekeepingDomainError("INVALID_BODY", "Request body must be an object");
  if (Object.keys(body).some((key) => !allowed.has(key)))
    throw new HousekeepingDomainError("INVALID_BODY", "Create request contains unsupported fields");
  return {
    roomId: parseHousekeepingId(body.roomId, "roomId"),
    bookingId: parseHousekeepingId(body.bookingId, "bookingId", { optional: true }),
    type: normalizeHousekeepingType(body.type),
    note: normalizeNote(body.note, { optional: true }),
    staffId: parseHousekeepingId(body.staffId, "staffId", { optional: true }),
  };
}

export function validateHousekeepingUpdate(body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new HousekeepingDomainError("INVALID_BODY", "Request body must be an object");
  const keys = Object.keys(body);
  if (!keys.length || keys.some((key) => !UPDATE_FIELDS.has(key)))
    throw new HousekeepingDomainError("INVALID_BODY", "Only status, note and staffId may be updated");
  const staffId = body.staffId === undefined || body.staffId === null
    ? undefined
    : parseHousekeepingId(body.staffId, "staffId");
  return {
    ...(body.status === undefined ? {} : { status: normalizeHousekeepingStatus(body.status) }),
    ...(body.note === undefined ? {} : { note: normalizeNote(body.note) }),
    ...(staffId === undefined ? {} : { staffId }),
  };
}

export function housekeepingTransitionData(task, nextInternalStatus, now = new Date()) {
  if (!task) throw new HousekeepingDomainError("TASK_NOT_FOUND", "Housekeeping task not found");
  const data = { status: nextInternalStatus };
  if (nextInternalStatus === "IN_PROGRESS" && !task.startedAt) data.startedAt = now;
  if (nextInternalStatus === "DONE" && !task.completedAt) data.completedAt = now;
  return data;
}

export function presentHousekeepingTask(task) {
  if (!task) return null;
  return {
    id: task.id,
    bookingId: task.bookingId ?? null,
    roomId: task.roomId,
    type: task.type,
    status: task.status === "DONE" ? "COMPLETED" : task.status,
    note: task.note ?? null,
    staffId: task.staffId ?? null,
    createdAt: task.createdAt,
    startedAt: task.startedAt ?? null,
    completedAt: task.completedAt ?? null,
    updatedAt: task.updatedAt,
    room: task.room ? { id: task.room.id, name: task.room.name } : null,
    staff: task.staff
      ? { id: task.staff.id, fullName: task.staff.user?.fullName ?? null, position: task.staff.position }
      : null,
  };
}

export function buildHousekeepingListWhere({ status, bookingId, q = "", staffId } = {}) {
  const keyword = typeof q === "string" ? q : String(q ?? "");
  return {
    ...(staffId === undefined ? {} : { staffId }),
    ...(status ? { status } : {}),
    ...(bookingId ? { bookingId } : {}),
    ...(keyword
      ? staffId === undefined
        ? { room: { name: { contains: keyword } } }
        : { OR: [{ room: { name: { contains: keyword } } }, { note: { contains: keyword } }] }
      : {}),
  };
}

export function mapHousekeepingError(error) {
  if (!(error instanceof HousekeepingDomainError))
    return { status: 500, message: "Internal server error" };
  if (["TASK_NOT_FOUND", "ROOM_NOT_FOUND", "BOOKING_NOT_FOUND", "STAFF_NOT_FOUND"].includes(error.code))
    return { status: 404, message: error.message };
  if (["STAFF_INELIGIBLE", "BOOKING_ROOM_MISMATCH", "TASK_CONFLICT"].includes(error.code))
    return { status: 409, message: error.message };
  return { status: 400, message: error.message };
}
