import { AppError } from "../utils/app-error.js";
import { parsePageLimitQuery } from "../utils/pagination.js";

const POSITION_VALUES = new Set([
  "ADMIN",
  "MANAGER",
  "RECEPTIONIST",
  "HOUSEKEEPING",
  "USER",
]);

const SORT_FIELDS = new Set(["name", "email", "position"]);

export class ShiftReadError extends AppError {
  constructor(code, message) {
    super(code, message, 400);
    this.name = "ShiftReadError";
  }
}

export function parseShiftDate(value, field) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ShiftReadError("INVALID_DATE", `${field} must use YYYY-MM-DD`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new ShiftReadError("INVALID_DATE", `${field} is not a valid date`);
  }
  return date;
}

export function parseShiftDateRange(query = {}) {
  if (!query.startDate || !query.endDate) {
    throw new ShiftReadError("REQUIRED_DATE", "startDate and endDate are required");
  }
  const startDate = parseShiftDate(query.startDate, "startDate");
  const endDate = parseShiftDate(query.endDate, "endDate");
  if (startDate > endDate) {
    throw new ShiftReadError("INVALID_DATE_RANGE", "startDate must not be after endDate");
  }
  return { startDate, endDate };
}

export function parseShiftScheduleQuery(query = {}) {
  const { startDate, endDate } = parseShiftDateRange(query);
  const { page, limit, skip } = parsePageLimitQuery(query, {
    defaultPage: 0,
    defaultLimit: 20,
    maxLimit: 100,
    pageBase: 0,
    coerceNumber: true,
    createError: ({ field }) => new ShiftReadError(
      field === "page" ? "INVALID_PAGE" : "INVALID_LIMIT",
      field === "page"
        ? "page must be a non-negative integer"
        : "limit must be between 1 and 100",
    ),
  });
  const position = query.position === undefined || query.position === ""
    ? null
    : String(query.position).toUpperCase();
  if (position && !POSITION_VALUES.has(position)) {
    throw new ShiftReadError("INVALID_POSITION", "Invalid position");
  }
  const parts = query.sort === undefined ? ["name", "asc"] : String(query.sort).split(",", -1);
  const sortField = parts[0]?.trim() || "name";
  const sortDirection = parts[1]?.trim().toLowerCase() || "asc";
  if (parts.length > 2 || !SORT_FIELDS.has(sortField) || !["asc", "desc"].includes(sortDirection)) {
    throw new ShiftReadError("INVALID_SORT", "sort must be name, email, or position followed by asc or desc");
  }
  return {
    startDate,
    endDate,
    page,
    limit,
    skip,
    position,
    q: typeof query.q === "string" ? query.q.trim() : "",
    sortField,
    sortDirection,
  };
}

export function shiftReadError(error) {
  return error instanceof ShiftReadError
    ? { status: 400, message: error.message }
    : { status: 500, message: "Internal server error" };
}
