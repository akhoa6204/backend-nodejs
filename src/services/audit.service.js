import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { buildOffsetMeta, parsePageLimitQuery } from "../utils/pagination.js";
import { matchAuditRule } from "../constants/audit-actions.js";
import { parseAuditQuery } from "../validators/audit.validator.js";
import baseLogger from "../utils/logger.js";

dayjs.extend(utc);
dayjs.extend(timezone);

const TZ = "Asia/Ho_Chi_Minh";
const logger = baseLogger.child({ module: "AuditService" });
const SECRET_KEY = /pass(word)?|token|secret|otp|signature|hash/i;
const MAX_STRING = 300;
const MAX_ITEMS = 50;
const MAX_DETAILS = 6000;

/** Copy of a request or response value that is safe and small enough to keep. */
export function sanitizeForAudit(value, depth = 0) {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= 4) return "…";
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((item) => sanitizeForAudit(item, depth + 1));
    if (value.length > MAX_ITEMS) items.push(`… +${value.length - MAX_ITEMS}`);
    return items;
  }
  if (typeof value === "object") {
    if (typeof value.toNumber === "function") return value.toNumber();
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SECRET_KEY.test(key) ? "***" : sanitizeForAudit(item, depth + 1)]));
  }
  return String(value);
}

/** The new record's id and a readable label, picked from the API response. */
export function pickResultRef(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const ref = {};
  for (const key of ["id", "code", "bookingCode", "invoiceCode", "number", "name", "fullName", "roomNumber", "status"]) {
    if (data[key] !== undefined && data[key] !== null && typeof data[key] !== "object") ref[key] = data[key];
  }
  return Object.keys(ref).length ? ref : null;
}

const limitDetails = (details) => {
  const text = JSON.stringify(details);
  if (text.length <= MAX_DETAILS) return details;
  return { truncated: true, preview: text.slice(0, MAX_DETAILS) };
};

/** Builds the log row for a finished request, or null when it is not logged. */
export function buildAuditEntry({ method, path, params = null, body, result, user, ip }) {
  const matched = matchAuditRule(method, path);
  if (!matched || !user?.id) return null;
  const { rule } = matched;
  const routeParams = { ...matched.params, ...(params ?? {}) };
  const ref = pickResultRef(result);
  const entityId = rule.idParam ? routeParams[rule.idParam] : ref?.id;
  const details = limitDetails({
    ...(body && typeof body === "object" && Object.keys(body).length ? { request: sanitizeForAudit(body) } : {}),
    ...(ref ? { result: ref } : {}),
  });
  return {
    actorId: user.id,
    actorRole: user.roleName ?? null,
    action: rule.action,
    category: rule.category,
    entityType: rule.entityType,
    entityId: entityId === undefined || entityId === null ? null : String(entityId).slice(0, 64),
    method: rule.method,
    path: String(path).slice(0, 255),
    details: Object.keys(details).length ? details : null,
    ip: ip ? String(ip).slice(0, 64) : null,
  };
}

/** Saves a log row. Never throws: a failed log write must not fail the change. */
export async function recordAudit(entry, { client = prisma } = {}) {
  if (!entry) return null;
  try {
    const actor = entry.actorId ? await client.user.findUnique({ where: { id: entry.actorId }, select: { fullName: true } }) : null;
    return await client.auditLog.create({ data: { ...entry, actorName: actor?.fullName?.slice(0, 120) ?? null } });
  } catch (error) {
    logger.warn({ outcome: "AUDIT_WRITE_FAILED", action: entry.action, error: error?.message });
    return null;
  }
}

const pageError = ({ field, reason, maxLimit }) => new AppError("INVALID_AUDIT_QUERY", reason === "MAX_EXCEEDED" ? `${field} must not exceed ${maxLimit}` : `${field} must be a positive integer`, 400);

const present = (row) => ({
  id: row.id,
  at: row.createdAt,
  actor: row.actorId ? { id: row.actorId, fullName: row.actorName, roleName: row.actorRole } : null,
  action: row.action,
  category: row.category,
  entityType: row.entityType,
  entityId: row.entityId,
  method: row.method,
  path: row.path,
  details: row.details ?? null,
  ip: row.ip,
});

export function auditWhere(filters) {
  const where = {};
  if (filters.category) where.category = filters.category;
  if (filters.action) where.action = filters.action;
  if (filters.actorId) where.actorId = filters.actorId;
  if (filters.entityType) where.entityType = filters.entityType;
  if (filters.entityId) where.entityId = filters.entityId;
  if (filters.from || filters.to) {
    where.createdAt = {};
    if (filters.from) where.createdAt.gte = dayjs.tz(filters.from, TZ).startOf("day").toDate();
    if (filters.to) where.createdAt.lt = dayjs.tz(filters.to, TZ).add(1, "day").startOf("day").toDate();
  }
  if (filters.q) where.OR = [{ actorName: { contains: filters.q } }, { entityId: { contains: filters.q } }, { path: { contains: filters.q } }];
  return where;
}

/** Activity log, newest first. */
export async function listAuditLogs(query = {}, { client = prisma } = {}) {
  const filters = parseAuditQuery(query);
  const { page, limit, skip } = parsePageLimitQuery(query, { defaultLimit: 30, createError: pageError });
  const where = auditWhere(filters);
  const [rows, total] = await Promise.all([
    client.auditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: limit }),
    client.auditLog.count({ where }),
  ]);
  return { items: rows.map(present), pagination: buildOffsetMeta({ page, limit, total }) };
}

/** People who appear in the log and how many entries each category has, for the filters. */
export async function getAuditFilters({ client = prisma } = {}) {
  const [actors, categories] = await Promise.all([
    client.auditLog.groupBy({ by: ["actorId", "actorName", "actorRole"], where: { actorId: { not: null } }, _count: { _all: true } }),
    client.auditLog.groupBy({ by: ["category"], _count: { _all: true } }),
  ]);
  const byActor = new Map();
  for (const row of actors) {
    const current = byActor.get(row.actorId);
    // The newest name wins when a person was renamed; counts add up.
    byActor.set(row.actorId, { id: row.actorId, fullName: current?.fullName ?? row.actorName, roleName: current?.roleName ?? row.actorRole, count: (current?.count ?? 0) + row._count._all });
  }
  return {
    actors: [...byActor.values()].sort((a, b) => String(a.fullName).localeCompare(String(b.fullName), "vi")),
    categories: Object.fromEntries(categories.map((row) => [row.category, row._count._all])),
  };
}
