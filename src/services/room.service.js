import { prisma } from "../config/prisma.js";
import { quoteStay } from "./pricing.service.js";
import { promotionResponse } from "../presenters/promotion.presenter.js";
import { resolvePromotionForBooking } from "./promotion.service.js";
import * as DateUtils from "../utils/date.js";
import { CURRENT_BLOCKING_BOOKING_STATUSES, ROOM_STATUSES } from "../constants/room.constants.js";
import { presentRoom, roomInclude } from "../presenters/room.presenter.js";
import { AppError } from "../utils/app-error.js";
import { buildOffsetMeta } from "../utils/pagination.js";

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const requireId = (value, message) => {
  const id = parseId(value);
  if (!id) throw new AppError("INVALID_ID", message, 400);
  return id;
};

const findActiveRoom = (id) =>
  prisma.room.findFirst({ where: { id, isActive: true }, include: roomInclude });

async function findActiveRoomOrThrow(id) {
  const room = await findActiveRoom(id);
  if (!room) throw new AppError("ROOM_NOT_FOUND", "Room not found", 404);
  return room;
}

export const MAX_FLOOR = 200;

/** Floor from the body, or from a numeric room name (301 -> 3, 1205 -> 12). */
export function resolveRoomFloor(rawFloor, name) {
  if (rawFloor === "" || rawFloor === null) return null;
  if (rawFloor !== undefined) {
    const floor = Number(rawFloor);
    if (!Number.isInteger(floor) || floor < -5 || floor > MAX_FLOOR)
      throw new AppError("INVALID_FLOOR", `floor must be an integer from -5 to ${MAX_FLOOR}`, 400);
    return floor;
  }
  return /^\d{3,4}$/.test(name ?? "") ? Math.floor(Number(name) / 100) : undefined;
}

async function assertActiveRoomType(id) {
  const roomType = await prisma.roomType.findFirst({ where: { id, isActive: true } });
  if (!roomType) throw new AppError("ROOM_TYPE_NOT_FOUND", "Room type not found", 404);
}

export async function createRoom(body = {}) {
  const { roomTypeId, name } = body;
  const normalizedName = typeof name === "string" ? name.trim() : "";
  const typeId = parseId(roomTypeId);
  if (!normalizedName) throw new AppError("NAME_REQUIRED", "Name is required", 400);
  if (!typeId) throw new AppError("ROOM_TYPE_REQUIRED", "roomTypeId is required", 400);

  const [duplicate, roomType] = await Promise.all([
    prisma.room.findFirst({ where: { name: normalizedName, isActive: true } }),
    prisma.roomType.findFirst({ where: { id: typeId, isActive: true } }),
  ]);
  if (duplicate) throw new AppError("ROOM_EXISTS", "Room already exists", 409);
  if (!roomType) throw new AppError("ROOM_TYPE_NOT_FOUND", "Room type not found", 404);

  const floor = resolveRoomFloor(body.floor, normalizedName);
  const room = await prisma.room.create({
    data: { roomTypeId: typeId, name: normalizedName, status: "VACANT_CLEAN", isActive: true, ...(floor !== undefined ? { floor } : {}) },
    include: roomInclude,
  });
  return presentRoom(room);
}

/**
 * Room list shared by the public and staff endpoints.
 * Callers validate input: `roomTypeId` is a positive integer or null,
 * `dates` comes from parseAvailabilityDates(query).
 */
export async function listRooms({ search = "", roomTypeId = null, dates = {}, floor = null, page, limit, skip }) {
  const where = {
    isActive: true,
    roomType: { isActive: true },
    ...(floor != null ? { floor } : {}),
    ...(search ? { name: { contains: search } } : {}),
    ...(roomTypeId ? { roomTypeId } : {}),
    ...(dates.start
      ? {
          status: "VACANT_CLEAN",
          bookings: {
            none: {
              status: { in: CURRENT_BLOCKING_BOOKING_STATUSES },
              checkIn: { lt: dates.end },
              checkOut: { gt: dates.start },
            },
          },
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.room.findMany({ where, include: roomInclude, orderBy: [{ floor: "asc" }, { name: "asc" }, { id: "asc" }], skip, take: limit }),
    prisma.room.count({ where }),
  ]);
  return { items: items.map(presentRoom), pagination: buildOffsetMeta({ page, limit, total }) };
}

export async function getRoom(rawId) {
  const id = requireId(rawId, "ID is invalid");
  return presentRoom(await findActiveRoomOrThrow(id));
}

export async function updateRoom(rawId, body = {}) {
  const id = requireId(rawId, "ID không hợp lệ");
  const current = await findActiveRoomOrThrow(id);
  const { name, roomTypeId, status, isActive } = body;

  if (status !== undefined) {
    throw new AppError("STATUS_NOT_EDITABLE", "Use the room status endpoint to change status", 400);
  }
  if (isActive !== undefined) {
    throw new AppError("ACTIVE_NOT_EDITABLE", "isActive cannot be changed through this endpoint", 400);
  }

  const normalizedName = name == null ? null : String(name).trim();
  if (name != null && !normalizedName) throw new AppError("INVALID_NAME", "Name is invalid", 400);

  const typeId = roomTypeId == null ? null : parseId(roomTypeId);
  if (roomTypeId != null && !typeId) {
    throw new AppError("INVALID_ROOM_TYPE_ID", "roomTypeId is invalid", 400);
  }

  if (normalizedName && normalizedName !== current.name) {
    const duplicate = await prisma.room.findFirst({
      where: { name: normalizedName, isActive: true, id: { not: id } },
    });
    if (duplicate) throw new AppError("ROOM_EXISTS", "Room already exists", 409);
  }
  if (typeId) await assertActiveRoomType(typeId);

  const floor = body.floor !== undefined ? resolveRoomFloor(body.floor, normalizedName ?? current.name) : undefined;
  const data = {
    ...(normalizedName != null ? { name: normalizedName } : {}),
    ...(typeId != null ? { roomTypeId: typeId } : {}),
    ...(floor !== undefined ? { floor } : {}),
  };
  if (!Object.keys(data).length) return presentRoom(current);

  const updated = await prisma.room.update({ where: { id }, data, include: roomInclude });
  return presentRoom(updated);
}

export async function deactivateRoom(rawId) {
  const id = requireId(rawId, "ID không hợp lệ");
  const room = await prisma.room.findFirst({ where: { id, isActive: true } });
  if (!room) throw new AppError("ROOM_NOT_FOUND", "Room not found", 404);
  await prisma.room.update({ where: { id }, data: { isActive: false, updatedAt: new Date() } });
}

/** Returns `{ room, changed }`. */
export async function updateRoomStatus(rawId, body = {}) {
  const id = requireId(rawId, "ID is invalid");
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "status") {
    throw new AppError("ONLY_STATUS", "Only status can be changed through this endpoint", 400);
  }
  if (!ROOM_STATUSES.includes(body.status)) {
    throw new AppError("INVALID_STATUS", "Room status is invalid", 400);
  }

  const current = await findActiveRoomOrThrow(id);
  if (current.status === body.status) return { room: presentRoom(current), changed: false };

  const updated = await prisma.room.update({
    where: { id },
    data: { status: body.status, updatedAt: new Date() },
    include: roomInclude,
  });
  return { room: presentRoom(updated), changed: true };
}

// ---------------------------------------------------------------------------
// Public (customer-facing)
// ---------------------------------------------------------------------------

export async function getPublicRoom(rawId) {
  const id = Number(rawId);
  if (Number.isNaN(id)) throw new AppError("INVALID_ID", "ID không hợp lệ", 400);
  const room = await prisma.room.findUnique({ where: { id, isActive: true }, include: roomInclude });
  if (!room) throw new AppError("ROOM_NOT_FOUND", "Không tìm thấy phòng", 404);
  return presentRoom(room);
}

export async function quoteRoom({ checkIn, checkOut, promoCode, roomId } = {}) {
  if (!checkIn || !checkOut || !roomId) {
    throw new AppError("QUOTE_FIELDS_REQUIRED", "checkIn, checkOut là bắt buộc", 400);
  }
  const startDate = DateUtils.toDate(checkIn);
  const endDate = DateUtils.toDate(checkOut);
  if (startDate >= endDate) {
    throw new AppError("INVALID_DATE_RANGE", "Ngày check-out phải sau ngày check-in", 400);
  }

  const room = await prisma.room.findUnique({
    where: { id: roomId, isActive: true },
    include: { roomType: true },
  });
  if (!room) throw new AppError("ROOM_NOT_FOUND", "Phòng không tồn tại", 400);

  const nights = DateUtils.computeNight(startDate, endDate);
  const base = Number(room.roomType.basePrice);
  const stay = await quoteStay(prisma, { roomType: room.roomType, checkIn: startDate, checkOut: endDate, channel: "WEBSITE" });
  const totalBefore = stay.subtotal;
  const now = new Date();
  const pricing = await resolvePromotionForBooking({
    totalBefore, promoCode, now,
    stay: { roomTypeId: room.roomType.id, nights, checkIn: startDate, bookedAt: now },
  });
  if (pricing.reason) throw new AppError("PROMOTION_REJECTED", pricing.reason, 400);

  return {
    nights,
    basePrice: base,
    nightlyRates: stay.nights.map(({ date, price, source }) => ({ date, price, source })),
    unitPrice: stay.unitPrice,
    stayRules: stay.stayRules,
    subtotal: totalBefore,
    autoDiscount: pricing.autoDiscount,
    totalDiscount: pricing.discountAmount,
    finalTotal: Math.max(0, totalBefore - pricing.discountAmount),
    promotionDiscount: pricing.promotionDiscount,
    autoPromotion: promotionResponse(pricing.autoPromotion),
    promotion: promotionResponse(pricing.manualPromotion),
  };
}
