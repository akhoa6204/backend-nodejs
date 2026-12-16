import { AppError } from "../utils/app-error.js";
import { AUDIT_ACTIONS, AUDIT_CATEGORIES } from "../constants/audit-actions.js";

const invalid = (message) => new AppError("INVALID_AUDIT_QUERY", message, 400);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const parseDate = (value, field) => {
  if (value === undefined || value === "") return null;
  if (typeof value !== "string" || !DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw invalid(`${field} must be a date YYYY-MM-DD`);
  return value;
};

/** Filters for the activity log list. Dates are days in the hotel's time zone. */
export function parseAuditQuery(query = {}) {
  const category = query.category ? String(query.category).toUpperCase() : null;
  if (category && !AUDIT_CATEGORIES.includes(category)) throw invalid(`category must be one of ${AUDIT_CATEGORIES.join(", ")}`);
  const action = query.action ? String(query.action).toUpperCase() : null;
  if (action && !AUDIT_ACTIONS.includes(action)) throw invalid("Unknown action");
  let actorId = null;
  if (query.actorId !== undefined && query.actorId !== "") {
    actorId = Number(query.actorId);
    if (!Number.isSafeInteger(actorId) || actorId <= 0) throw invalid("actorId must be a positive integer");
  }
  const from = parseDate(query.from, "from");
  const to = parseDate(query.to, "to");
  if (from && to && to < from) throw invalid("to must not be before from");
  const entityType = query.entityType ? String(query.entityType).toUpperCase().slice(0, 24) : null;
  const entityId = query.entityId ? String(query.entityId).slice(0, 64) : null;
  const q = typeof query.q === "string" && query.q.trim() ? query.q.trim().slice(0, 100) : null;
  return { category, action, actorId, from, to, entityType, entityId, q };
}
