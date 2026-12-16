import { success, bad } from "../utils/response.js";
import { prisma } from "../config/prisma.js";
import { promotionResponse } from "../contracts/promotion.contract.js";
import { resolvePromotionForBooking } from "../services/promotion.service.js";
import * as DateUtils from "../utils/date.js";
import { buildOffsetMeta, parsePageLimit } from "../utils/pagination.js";
import {
  CURRENT_BLOCKING_BOOKING_STATUSES,
  parseAvailabilityDates,
  presentRoom,
  roomInclude,
} from "../contracts/room.contract.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({
  module: "RoomController",
});

export async function quote(req, res) {
  try {
    const { checkIn, checkOut, promoCode, roomId } = req.body || {};

    if (!checkIn || !checkOut || !roomId) {
      return bad(res, "checkIn, checkOut là bắt buộc", 400);
    }

    const startDate = DateUtils.toDate(checkIn);
    const endDate = DateUtils.toDate(checkOut);

    if (startDate >= endDate) {
      return bad(res, "Ngày check-out phải sau ngày check-in", 400);
    }

    const room = await prisma.room.findUnique({
      where: {
        id: roomId,
        isActive: true,
      },
      include: {
        roomType: true,
      },
    });

    if (!room) {
      return bad(res, "Phòng không tồn tại", 400);
    }

    const nights = DateUtils.computeNight(startDate, endDate);
    const base = Number(room.roomType.basePrice);
    const totalBefore = base * nights;

    const pricing = await resolvePromotionForBooking({
      totalBefore,
      promoCode,
      now: new Date(),
    });

    if (pricing.reason) {
      return bad(res, pricing.reason, 400);
    }

    return success(res, {
      nights,
      basePrice: base,
      subtotal: totalBefore,
      autoDiscount: pricing.autoDiscount,
      totalDiscount: pricing.discountAmount,
      finalTotal: Math.max(0, totalBefore - pricing.discountAmount),
      promotionDiscount: pricing.promotionDiscount,
      autoPromotion: promotionResponse(pricing.autoPromotion),
      promotion: promotionResponse(pricing.manualPromotion),
    });
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomId: req.body?.roomId,
        checkIn: req.body?.checkIn,
        checkOut: req.body?.checkOut,
      },
      "Room quote failed",
    );

    return bad(res, "Có lỗi xảy ra", 500);
  }
}

export async function list(req, res) {
  try {
    const { roomTypeId, q } = req.query;

    const parsedRoomTypeId =
      roomTypeId === undefined ? undefined : Number(roomTypeId);

    if (
      parsedRoomTypeId !== undefined &&
      (!Number.isInteger(parsedRoomTypeId) || parsedRoomTypeId <= 0)
    ) {
      return bad(res, "Invalid roomTypeId", 400);
    }

    const { page, limit, skip } = parsePageLimit(req, {
      defaultLimit: 6,
    });

    const dates = parseAvailabilityDates(req.query);

    if (dates.error) {
      return bad(res, dates.error, 400);
    }

    const where = {
      ...(parsedRoomTypeId !== undefined
        ? {
            roomTypeId: parsedRoomTypeId,
          }
        : {}),

      ...(q
        ? {
            name: {
              contains: q,
            },
          }
        : {}),

      isActive: true,

      roomType: {
        isActive: true,
      },

      ...(dates.start
        ? {
            status: "VACANT_CLEAN",
            bookings: {
              none: {
                status: {
                  in: CURRENT_BLOCKING_BOOKING_STATUSES,
                },
                checkIn: {
                  lt: dates.end,
                },
                checkOut: {
                  gt: dates.start,
                },
              },
            },
          }
        : {}),
    };

    const [rooms, total] = await Promise.all([
      prisma.room.findMany({
        where,
        include: roomInclude,
        orderBy: {
          id: "asc",
        },
        skip,
        take: limit,
      }),

      prisma.room.count({
        where,
      }),
    ]);

    return success(
      res,
      rooms.map(presentRoom),
      "OK",
      200,
      buildOffsetMeta({
        page,
        limit,
        total,
      }),
    );
  } catch (e) {
    logger.error(
      {
        err: e,
        userId: req.user?.id,
        roomTypeId: req.query?.roomTypeId,
        checkIn: req.query?.checkIn,
        checkOut: req.query?.checkOut,
        page: req.query?.page,
        limit: req.query?.limit,
      },
      "List rooms failed",
    );

    return bad(res, "Lỗi máy chủ", 500);
  }
}

export async function getById(req, res) {
  try {
    const id = Number(req.params.id);

    if (Number.isNaN(id)) {
      return bad(res, "ID không hợp lệ", 400);
    }

    const room = await prisma.room.findUnique({
      where: {
        id,
        isActive: true,
      },
      include: roomInclude,
    });

    if (!room) {
      return bad(res, "Không tìm thấy phòng", 404);
    }

    return success(res, presentRoom(room));
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomId: req.params?.id,
      },
      "Get room detail failed",
    );

    return bad(res, "Lỗi máy chủ", 500);
  }
}
