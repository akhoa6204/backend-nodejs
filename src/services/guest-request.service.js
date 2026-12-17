import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { buildOffsetMeta, parsePageLimitQuery } from "../utils/pagination.js";

export const GUEST_REQUEST_TYPES = Object.freeze(["HOUSEKEEPING", "AMENITY", "MAINTENANCE", "FOOD", "OTHER"]);
export const GUEST_REQUEST_STATUSES = Object.freeze(["OPEN", "IN_PROGRESS", "DONE", "CANCELLED"]);
const ACTIVE = ["OPEN", "IN_PROGRESS"];
/** Allowed status changes. DONE and CANCELLED are final. */
const NEXT = Object.freeze({ OPEN: ["IN_PROGRESS", "DONE", "CANCELLED"], IN_PROGRESS: ["DONE", "CANCELLED"], DONE: [], CANCELLED: [] });

const invalid = (message) => new AppError("INVALID_GUEST_REQUEST", message, 400);
const notFound = () => new AppError("GUEST_REQUEST_NOT_FOUND", "Không tìm thấy yêu cầu", 404);
const pageError = ({ field, reason, maxLimit }) => new AppError(
  "INVALID_PAGINATION",
  reason === "MAX_EXCEEDED" ? `${field} must not exceed ${maxLimit}` : `${field} must be a positive integer`,
  400,
);

const include = Object.freeze({
  booking: { select: { id: true, bookingCode: true, fullName: true, phone: true } },
  room: { select: { id: true, name: true } },
  handledBy: { select: { id: true, fullName: true } },
});

export const guestRequestCode = (id) => `YC-${String(id).padStart(4, "0")}`;

export function presentGuestRequest(row) {
  return {
    id: row.id,
    code: guestRequestCode(row.id),
    bookingId: row.bookingId,
    bookingCode: row.booking?.bookingCode ?? null,
    guestName: row.booking?.fullName ?? null,
    guestPhone: row.booking?.phone ?? null,
    room: row.room ? { id: row.room.id, name: row.room.name } : null,
    type: row.type,
    content: row.content,
    status: row.status,
    source: row.source,
    note: row.note,
    handledBy: row.handledBy ? { id: row.handledBy.id, fullName: row.handledBy.fullName } : null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function positiveId(value, field) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw invalid(`${field} must be a positive integer`);
  return id;
}

function text(value, field, max, required = false) {
  if (value == null || (typeof value === "string" && !value.trim())) {
    if (required) throw invalid(`${field} is required`);
    return null;
  }
  if (typeof value !== "string") throw invalid(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw invalid(`${field} must be at most ${max} characters`);
  return trimmed;
}

export function parseGuestRequestCreate(body = {}) {
  const type = body?.type;
  if (!GUEST_REQUEST_TYPES.includes(type)) throw invalid(`type must be one of ${GUEST_REQUEST_TYPES.join(", ")}`);
  return { type, content: text(body.content, "content", 500, true) };
}

async function findStayingBooking(client, bookingId, where = {}) {
  const booking = await client.booking.findFirst({ where: { id: bookingId, ...where }, select: { id: true, roomId: true, status: true } });
  if (!booking) throw new AppError("BOOKING_NOT_FOUND", "Booking not found", 404);
  if (booking.status !== "CHECKED_IN") throw new AppError("BOOKING_NOT_IN_STAY", "Chỉ gửi được yêu cầu khi đang lưu trú", 409);
  return booking;
}

// ---- Guest ---------------------------------------------------------------------

export async function createGuestRequestForCustomer(userId, rawBookingId, body, { client = prisma } = {}) {
  const bookingId = positiveId(rawBookingId, "bookingId");
  const data = parseGuestRequestCreate(body);
  const booking = await findStayingBooking(client, bookingId, { customer: { is: { userId: Number(userId) } } });
  const row = await client.guestRequest.create({
    data: { ...data, bookingId, roomId: booking.roomId, source: "GUEST", createdById: Number(userId) || null },
    include,
  });
  return presentGuestRequest(row);
}

export async function listGuestRequestsForCustomer(userId, rawBookingId, { client = prisma } = {}) {
  const bookingId = positiveId(rawBookingId, "bookingId");
  const booking = await client.booking.findFirst({ where: { id: bookingId, customer: { is: { userId: Number(userId) } } }, select: { id: true } });
  if (!booking) throw new AppError("BOOKING_NOT_FOUND", "Booking not found", 404);
  const rows = await client.guestRequest.findMany({ where: { bookingId }, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  return rows.map(presentGuestRequest);
}

/** A guest can withdraw a request that nobody has started on. */
export async function cancelGuestRequestForCustomer(userId, rawBookingId, rawRequestId, { client = prisma } = {}) {
  const bookingId = positiveId(rawBookingId, "bookingId");
  const id = positiveId(rawRequestId, "requestId");
  const row = await client.guestRequest.findFirst({ where: { id, bookingId, booking: { customer: { is: { userId: Number(userId) } } } } });
  if (!row) throw notFound();
  if (row.status !== "OPEN") throw new AppError("GUEST_REQUEST_LOCKED", "Yêu cầu đã được xử lý, không thể huỷ", 409);
  const updated = await client.guestRequest.update({ where: { id }, data: { status: "CANCELLED", resolvedAt: new Date() }, include });
  return presentGuestRequest(updated);
}

// ---- Staff ---------------------------------------------------------------------

export async function listGuestRequests(query = {}, { client = prisma } = {}) {
  const { page, limit, skip } = parsePageLimitQuery(query, { defaultLimit: 20, createError: pageError });
  const status = query.status;
  if (status && status !== "ACTIVE" && !GUEST_REQUEST_STATUSES.includes(status)) throw invalid("status is invalid");
  const type = query.type;
  if (type && !GUEST_REQUEST_TYPES.includes(type)) throw invalid("type is invalid");
  const q = typeof query.q === "string" ? query.q.trim() : "";
  const where = {
    ...(status === "ACTIVE" ? { status: { in: ACTIVE } } : status ? { status } : {}),
    ...(type ? { type } : {}),
    ...(q ? { OR: [
      { content: { contains: q } },
      { booking: { is: { bookingCode: { contains: q } } } },
      { booking: { is: { fullName: { contains: q } } } },
      { room: { is: { name: { contains: q } } } },
    ] } : {}),
  };
  const [rows, total, counts] = await Promise.all([
    client.guestRequest.findMany({ where, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: limit }),
    client.guestRequest.count({ where }),
    client.guestRequest.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const summary = Object.fromEntries(GUEST_REQUEST_STATUSES.map((value) => [value, 0]));
  for (const row of counts) summary[row.status] = row._count._all;
  return { items: rows.map(presentGuestRequest), summary, pagination: buildOffsetMeta({ page, limit, total }) };
}

/** Front desk logs a request the guest made by phone or in person. */
export async function createGuestRequestByStaff(body = {}, { userId = null, client = prisma } = {}) {
  const bookingId = positiveId(body?.bookingId, "bookingId");
  const data = parseGuestRequestCreate(body);
  const booking = await findStayingBooking(client, bookingId);
  const row = await client.guestRequest.create({
    data: { ...data, bookingId, roomId: booking.roomId, source: "STAFF", createdById: userId },
    include,
  });
  return presentGuestRequest(row);
}

export async function updateGuestRequest(rawId, body = {}, { userId = null, client = prisma, now = new Date() } = {}) {
  const id = positiveId(rawId, "id");
  const row = await client.guestRequest.findUnique({ where: { id } });
  if (!row) throw notFound();
  const data = {};
  if (body.status !== undefined) {
    if (!GUEST_REQUEST_STATUSES.includes(body.status)) throw invalid("status is invalid");
    if (body.status !== row.status) {
      if (!NEXT[row.status].includes(body.status)) {
        throw new AppError("INVALID_GUEST_REQUEST_STATUS", `Không thể chuyển yêu cầu từ ${row.status} sang ${body.status}`, 409);
      }
      data.status = body.status;
      data.handledById = userId;
      data.resolvedAt = ["DONE", "CANCELLED"].includes(body.status) ? now : null;
    }
  }
  if (body.note !== undefined) data.note = text(body.note, "note", 255);
  if (!Object.keys(data).length) throw invalid("Nothing to update");
  const updated = await client.guestRequest.update({ where: { id }, data, include });
  return presentGuestRequest(updated);
}
