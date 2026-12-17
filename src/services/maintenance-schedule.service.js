import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { MAINTENANCE_PRIORITIES } from "../validators/maintenance.validator.js";

const DAY_MS = 86_400_000;
const invalid = (message) => new AppError("INVALID_MAINTENANCE_SCHEDULE", message, 400);
const include = Object.freeze({ room: { select: { id: true, name: true } } });

const dateKey = (date) => date.toISOString().slice(0, 10);
const addDays = (date, days) => new Date(date.getTime() + days * DAY_MS);
/** Today's date in hotel time (UTC+7), as a UTC-midnight Date like the DATE column. */
export const hotelToday = (now = new Date()) => new Date(`${new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10)}T00:00:00.000Z`);

export function presentMaintenanceSchedule(row) {
  return {
    id: row.id,
    room: row.room ? { id: row.room.id, name: row.room.name } : null,
    location: row.location,
    category: row.category,
    description: row.description,
    priority: row.priority,
    intervalDays: row.intervalDays,
    nextDueAt: dateKey(row.nextDueAt),
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function text(value, field, max, required = false) {
  if (value == null || (typeof value === "string" && !value.trim())) {
    if (required) throw invalid(`${field} is required`);
    return null;
  }
  if (typeof value !== "string") throw invalid(`${field} must be a string`);
  if (value.trim().length > max) throw invalid(`${field} must be at most ${max} characters`);
  return value.trim();
}

function interval(value) {
  const days = Number(value);
  if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw invalid("intervalDays must be between 1 and 365");
  return days;
}

function dueDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))
    throw invalid("nextDueAt must be a date (YYYY-MM-DD)");
  return new Date(`${value}T00:00:00.000Z`);
}

export function parseScheduleCreate(body = {}) {
  const roomId = body.roomId == null || body.roomId === "" ? null : Number(body.roomId);
  if (roomId !== null && (!Number.isSafeInteger(roomId) || roomId <= 0)) throw invalid("roomId must be a positive integer");
  const location = text(body.location, "location", 120);
  if (!roomId && !location) throw invalid("roomId or location is required");
  const priority = body.priority ?? "MEDIUM";
  if (!MAINTENANCE_PRIORITIES.includes(priority)) throw invalid("priority is invalid");
  return {
    roomId,
    location: roomId ? null : location,
    category: text(body.category, "category", 60, true),
    description: text(body.description, "description", 2000, true),
    priority,
    intervalDays: interval(body.intervalDays),
    nextDueAt: dueDate(body.nextDueAt),
  };
}

export function parseScheduleUpdate(body = {}) {
  const patch = {};
  if ("category" in body) patch.category = text(body.category, "category", 60, true);
  if ("description" in body) patch.description = text(body.description, "description", 2000, true);
  if ("priority" in body) {
    if (!MAINTENANCE_PRIORITIES.includes(body.priority)) throw invalid("priority is invalid");
    patch.priority = body.priority;
  }
  if ("intervalDays" in body) patch.intervalDays = interval(body.intervalDays);
  if ("nextDueAt" in body) patch.nextDueAt = dueDate(body.nextDueAt);
  if ("isActive" in body) {
    if (typeof body.isActive !== "boolean") throw invalid("isActive must be a boolean");
    patch.isActive = body.isActive;
  }
  if (!Object.keys(patch).length) throw invalid("Send at least one field to update");
  return patch;
}

export async function listMaintenanceSchedules({ client = prisma } = {}) {
  const rows = await client.maintenanceSchedule.findMany({ include, orderBy: [{ isActive: "desc" }, { nextDueAt: "asc" }, { id: "asc" }] });
  return rows.map(presentMaintenanceSchedule);
}

export async function createMaintenanceSchedule(body, { userId = null, client = prisma } = {}) {
  const data = parseScheduleCreate(body);
  if (data.roomId && !(await client.room.findUnique({ where: { id: data.roomId }, select: { id: true } })))
    throw new AppError("ROOM_NOT_FOUND", "Room not found", 404);
  const row = await client.maintenanceSchedule.create({ data: { ...data, createdById: userId }, include });
  return presentMaintenanceSchedule(row);
}

export async function updateMaintenanceSchedule(rawId, body, { client = prisma } = {}) {
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) throw invalid("id must be a positive integer");
  const patch = parseScheduleUpdate(body);
  const existing = await client.maintenanceSchedule.findUnique({ where: { id }, select: { id: true } });
  if (!existing) throw new AppError("MAINTENANCE_SCHEDULE_NOT_FOUND", "Maintenance schedule not found", 404);
  const row = await client.maintenanceSchedule.update({ where: { id }, data: patch, include });
  return presentMaintenanceSchedule(row);
}

/**
 * Opens a ticket for every active schedule that is due, unless the previous
 * ticket from that schedule is still open, then moves nextDueAt past today.
 */
export async function runDueMaintenanceSchedules({ client = prisma, now = new Date() } = {}) {
  const today = hotelToday(now);
  const due = await client.maintenanceSchedule.findMany({ where: { isActive: true, nextDueAt: { lte: today } } });
  let created = 0;
  for (const schedule of due) {
    const open = await client.maintenanceTicket.findFirst({
      where: { scheduleId: schedule.id, status: { in: ["OPEN", "IN_PROGRESS", "WAITING_PARTS"] } },
      select: { id: true },
    });
    if (!open) {
      await client.maintenanceTicket.create({
        data: {
          roomId: schedule.roomId,
          location: schedule.location,
          category: schedule.category,
          description: schedule.description,
          priority: schedule.priority,
          status: "OPEN",
          scheduleId: schedule.id,
          note: "Bảo trì định kỳ",
          reportedById: schedule.createdById,
        },
      });
      created += 1;
    }
    let next = schedule.nextDueAt;
    while (next <= today) next = addDays(next, schedule.intervalDays);
    await client.maintenanceSchedule.update({ where: { id: schedule.id }, data: { nextDueAt: next } });
  }
  return { due: due.length, created };
}
