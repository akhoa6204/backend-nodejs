import { prisma } from "../config/prisma.js";
import { BLOCKING_BOOKING_STATUSES } from "../constants/booking.constants.js";
import { maintenanceCode, maintenanceInclude, presentMaintenanceTicket } from "../presenters/maintenance.presenter.js";
import { AppError } from "../utils/app-error.js";
import { buildOffsetMeta, parsePageLimitQuery } from "../utils/pagination.js";
import {
  OPEN_MAINTENANCE_STATUSES,
  parseMaintenanceCreate,
  parseMaintenanceId,
  parseMaintenanceListQuery,
  parseMaintenanceUpdate,
  parseRoomReopen,
} from "../validators/maintenance.validator.js";

const OCCUPIED_ROOM_STATUSES = ["OCCUPIED_CLEAN", "OCCUPIED_DIRTY"];
const CLOSED = ["DONE", "CANCELLED"];
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const pageError = ({ field, reason, maxLimit }) => new AppError(
  "INVALID_PAGINATION",
  reason === "MAX_EXCEEDED" ? `${field} must not exceed ${maxLimit}` : `${field} must be a positive integer`,
  400,
);

export async function listMaintenanceTickets(query = {}, client = prisma) {
  const { page, limit, skip } = parsePageLimitQuery(query, { defaultLimit: 20, createError: pageError });
  const { status, scope, q } = parseMaintenanceListQuery(query);
  const where = {
    ...(status === "ACTIVE" ? { status: { in: [...OPEN_MAINTENANCE_STATUSES] } } : status ? { status } : {}),
    ...(scope === "ROOM" ? { roomId: { not: null } } : scope === "COMMON" ? { roomId: null } : {}),
    ...(q
      ? {
        OR: [
          { description: { contains: q } },
          { location: { contains: q } },
          { vendor: { contains: q } },
          { category: { contains: q } },
          { room: { is: { name: { contains: q } } } },
        ],
      }
      : {}),
  };
  const [tickets, total] = await Promise.all([
    client.maintenanceTicket.findMany({ where, include: maintenanceInclude, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: limit }),
    client.maintenanceTicket.count({ where }),
  ]);
  return { items: tickets.map(presentMaintenanceTicket), pagination: buildOffsetMeta({ page, limit, total }) };
}

const startOfUtcDay = (now) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** Cards and the "rooms out of service" panel on the maintenance page. */
export async function getMaintenanceSummary({ now = new Date(), client = prisma } = {}) {
  const active = { status: { in: [...OPEN_MAINTENANCE_STATUSES] } };
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [open, highOpen, unassigned, lastSevenDays, resolvedThisMonth, blocking] = await Promise.all([
    client.maintenanceTicket.count({ where: active }),
    client.maintenanceTicket.count({ where: { ...active, priority: "HIGH" } }),
    client.maintenanceTicket.count({ where: { ...active, vendor: null } }),
    client.maintenanceTicket.count({ where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS) } } }),
    client.maintenanceTicket.findMany({
      where: { status: "DONE", resolvedAt: { gte: monthStart } },
      select: { createdAt: true, resolvedAt: true },
    }),
    client.maintenanceTicket.findMany({
      where: { ...active, blocksRoom: true, room: { is: { status: "OUT_OF_SERVICE" } } },
      include: maintenanceInclude,
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const averageResolveHours = resolvedThisMonth.length
    ? Math.round((resolvedThisMonth.reduce((sum, t) => sum + (t.resolvedAt - t.createdAt), 0) / resolvedThisMonth.length / HOUR_MS) * 10) / 10
    : null;

  const today = startOfUtcDay(now);
  const outOfServiceRooms = [];
  const seenRooms = new Set();
  for (const ticket of blocking) {
    if (seenRooms.has(ticket.roomId)) continue;
    seenRooms.add(ticket.roomId);
    const affected = await client.booking.findMany({
      where: {
        roomId: ticket.roomId,
        status: { in: [...BLOCKING_BOOKING_STATUSES] },
        checkOut: { gt: today },
        ...(ticket.expectedDoneAt ? { checkIn: { lt: ticket.expectedDoneAt } } : {}),
      },
      orderBy: { checkIn: "asc" },
      select: { id: true, bookingCode: true, fullName: true, checkIn: true },
    });
    outOfServiceRooms.push({
      room: presentMaintenanceTicket(ticket).room,
      ticket: { id: ticket.id, code: maintenanceCode(ticket.id), category: ticket.category, description: ticket.description, expectedDoneAt: ticket.expectedDoneAt?.toISOString() ?? null },
      affectedBookings: affected.map((b) => ({ id: b.id, bookingCode: b.bookingCode, guestName: b.fullName, checkInDate: b.checkIn.toISOString().slice(0, 10) })),
    });
  }

  return { open, highOpen, unassigned, lastSevenDays, averageResolveHours, outOfServiceRooms };
}

async function lockRoom(tx, roomId) {
  await tx.$queryRaw`SELECT id FROM Room WHERE id = ${roomId} FOR UPDATE`;
  const room = await tx.room.findUnique({ where: { id: roomId }, select: { id: true, status: true, isActive: true } });
  if (!room) throw new AppError("ROOM_NOT_FOUND", "Room not found", 404);
  return room;
}

async function lockTicket(tx, id) {
  await tx.$queryRaw`SELECT id FROM MaintenanceTicket WHERE id = ${id} FOR UPDATE`;
  const ticket = await tx.maintenanceTicket.findUnique({ where: { id } });
  if (!ticket) throw new AppError("MAINTENANCE_NOT_FOUND", "Maintenance ticket not found", 404);
  return ticket;
}

/** Puts an out-of-service room back on sale once no other active ticket blocks it. */
async function releaseRoomIfUnblocked(tx, ticket, nextRoomStatus) {
  if (!ticket.blocksRoom || !ticket.roomId) return;
  const room = await lockRoom(tx, ticket.roomId);
  if (room.status !== "OUT_OF_SERVICE") return;
  const otherBlocker = await tx.maintenanceTicket.findFirst({
    where: { id: { not: ticket.id }, roomId: ticket.roomId, blocksRoom: true, status: { in: [...OPEN_MAINTENANCE_STATUSES] } },
    select: { id: true },
  });
  if (!otherBlocker) await tx.room.update({ where: { id: ticket.roomId }, data: { status: nextRoomStatus } });
}

/** Report an issue. With blocksRoom the room goes OUT_OF_SERVICE (not allowed while a guest is in it). */
export async function createMaintenanceTicket(body, { userId = null, client = prisma } = {}) {
  const input = parseMaintenanceCreate(body);
  return client.$transaction(async (tx) => {
    if (input.roomId) {
      const room = await lockRoom(tx, input.roomId);
      if (input.blocksRoom) {
        if (OCCUPIED_ROOM_STATUSES.includes(room.status))
          throw new AppError("ROOM_OCCUPIED", "A guest is in this room; move the guest before taking it out of service", 409);
        await tx.room.update({ where: { id: room.id }, data: { status: "OUT_OF_SERVICE" } });
      }
    }
    const ticket = await tx.maintenanceTicket.create({
      data: { ...input, status: "OPEN", reportedById: Number.isSafeInteger(Number(userId)) ? Number(userId) : null },
      include: maintenanceInclude,
    });
    return presentMaintenanceTicket(ticket);
  });
}

export async function updateMaintenanceTicket(rawId, body, { now = new Date(), client = prisma } = {}) {
  const id = parseMaintenanceId(rawId);
  const patch = parseMaintenanceUpdate(body);
  return client.$transaction(async (tx) => {
    const ticket = await lockTicket(tx, id);
    if (CLOSED.includes(ticket.status) && Object.keys(patch).some((key) => key !== "note"))
      throw new AppError("MAINTENANCE_CLOSED", "This ticket is closed; only the note can change", 409);
    if (patch.status === "DONE" && ticket.blocksRoom)
      throw new AppError("USE_REOPEN_ROOM", "This ticket blocks a room; finish it with reopen-room after the checks", 409);
    const data = { ...patch };
    if (patch.status && CLOSED.includes(patch.status)) data.resolvedAt = now;
    if (patch.status === "CANCELLED") await releaseRoomIfUnblocked(tx, ticket, "VACANT_DIRTY");
    const updated = await tx.maintenanceTicket.update({ where: { id }, data, include: maintenanceInclude });
    return presentMaintenanceTicket(updated);
  });
}

/** Close a room-blocking ticket after the checks and put the room back on sale (clean). */
export async function reopenMaintenanceRoom(rawId, body, { now = new Date(), client = prisma } = {}) {
  const id = parseMaintenanceId(rawId);
  parseRoomReopen(body);
  return client.$transaction(async (tx) => {
    const ticket = await lockTicket(tx, id);
    if (!ticket.blocksRoom || !ticket.roomId)
      throw new AppError("MAINTENANCE_NOT_BLOCKING", "This ticket does not block a room", 409);
    if (CLOSED.includes(ticket.status))
      throw new AppError("MAINTENANCE_CLOSED", "This ticket is already closed", 409);
    await releaseRoomIfUnblocked(tx, ticket, "VACANT_CLEAN");
    const updated = await tx.maintenanceTicket.update({
      where: { id },
      data: { status: "DONE", resolvedAt: now },
      include: maintenanceInclude,
    });
    return presentMaintenanceTicket(updated);
  });
}
