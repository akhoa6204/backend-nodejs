import { prisma } from "../config/prisma.js";
import { success, bad } from "../utils/response.js";
import { parsePageLimit, buildOffsetMeta } from "../utils/pagination.js";
import { calculateRoomTypeAutoDiscount } from "../services/promotion.service.js";
import {
  CURRENT_BLOCKING_BOOKING_STATUSES,
  parseAvailabilityDates,
} from "../contracts/room.contract.js";
import {
  presentRoomType,
  roomTypeInclude,
} from "../contracts/room-type.contract.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({
  module: "RoomTypeController",
});

export async function list(req, res) {
  try {
    const { q, capacity, sort, sortBy, sortOrder } = req.query || {};

    const capacityNum =
      capacity && !isNaN(Number(capacity)) ? Number(capacity) : undefined;

    if (
      capacity !== undefined &&
      (!Number.isInteger(capacityNum) || capacityNum < 1)
    ) {
      return bad(res, "Capacity is invalid", 400);
    }

    const { page, limit, skip } = parsePageLimit(req, {
      defaultLimit: 10,
    });

    const dates = parseAvailabilityDates(req.query);

    if (dates.error) {
      return bad(res, dates.error, 400);
    }

    const allowedSortFields = new Set([
      "id",
      "name",
      "basePrice",
      "capacity",
      "createdAt",
    ]);

    const requestedSortBy = sortBy || "basePrice";

    if (!allowedSortFields.has(requestedSortBy)) {
      return bad(res, "sortBy is invalid", 400);
    }

    const requestedSortOrder =
      sort === "price-desc" ? "desc" : String(sortOrder || "asc").toLowerCase();

    if (!["asc", "desc"].includes(requestedSortOrder)) {
      return bad(res, "sortOrder is invalid", 400);
    }

    const orderBy = [
      {
        [requestedSortBy]: requestedSortOrder,
      },
      {
        id: "desc",
      },
    ];

    const where = {
      isActive: true,

      ...(q && {
        OR: [
          {
            name: {
              contains: q,
            },
          },
          {
            description: {
              contains: q,
            },
          },
        ],
      }),
    };

    const [rows, total] = await Promise.all([
      prisma.roomType.findMany({
        where,
        orderBy,
        select: {
          id: true,
          name: true,
          description: true,
          capacity: true,
          basePrice: true,
          amenities: roomTypeInclude.amenities,
          images: roomTypeInclude.images,
        },
        skip,
        take: limit,
      }),

      prisma.roomType.count({
        where,
      }),
    ]);

    const items = await Promise.all(
      rows.map(async (roomType) => {
        const { id, basePrice } = roomType;

        const { discountAmount } = await calculateRoomTypeAutoDiscount({
          basePrice: Number(basePrice ?? 0),
          startDate: dates.start ?? new Date(),
          endDate: dates.end ?? new Date(),
        });

        const hasAvailabilityFilter = Boolean(dates.start && capacityNum);

        const availableRoom = hasAvailabilityFilter
          ? await prisma.room.findFirst({
              where: {
                roomTypeId: id,
                isActive: true,
                status: "VACANT_CLEAN",

                roomType: {
                  isActive: true,
                  capacity: {
                    gte: capacityNum,
                  },
                },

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
              },
              select: {
                id: true,
              },
            })
          : null;

        return presentRoomType(roomType, {
          discount: Number(discountAmount ?? 0),
          discountAmount: Number(discountAmount ?? 0),
          image: roomType.images?.[0]?.url ?? null,

          ...(hasAvailabilityFilter
            ? {
                roomId: availableRoom?.id ?? null,
                isAvailable: Boolean(availableRoom),
              }
            : {}),
        });
      }),
    );

    return success(
      res,
      items,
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
        capacity: req.query?.capacity,
        page: req.query?.page,
        limit: req.query?.limit,
      },
      "List room types failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function getById(req, res) {
  try {
    const id = Number(req.params.id);

    if (!id) {
      return bad(res, "Thiếu ID loại phòng", 400);
    }

    const roomType = await prisma.roomType.findFirst({
      where: {
        id,
        isActive: true,
      },
      include: roomTypeInclude,
    });

    if (!roomType) {
      return bad(res, "Không tìm thấy loại phòng", 404);
    }

    const { discountAmount } = await calculateRoomTypeAutoDiscount({
      basePrice: Number(roomType.basePrice ?? 0),
    });

    const data = presentRoomType(roomType, {
      discount: Number(discountAmount ?? 0),
      discountAmount: Number(discountAmount ?? 0),
    });

    return success(res, data);
  } catch (e) {
    logger.error(
      {
        err: e,
        userId: req.user?.id,
        roomTypeId: req.params?.id,
      },
      "Get room type detail failed",
    );

    return bad(res, "Lỗi máy chủ", 500);
  }
}

export async function getRoomAvailable(req, res) {
  try {
    const { id } = req.params;
    const { checkIn, checkOut } = req.query;

    if (!id || !checkIn || !checkOut) {
      return bad(res, "Thiếu thông tin ID, ngày đến, ngày đi.", 400);
    }

    const dates = parseAvailabilityDates({
      checkIn,
      checkOut,
    });

    if (dates.error) {
      return bad(res, dates.error, 400);
    }

    const roomType = await prisma.roomType.findFirst({
      where: {
        id: Number(id),
        isActive: true,
      },
    });

    if (!roomType) {
      return bad(res, "Room type not found", 404);
    }

    const availableRoom = await prisma.room.findFirst({
      where: {
        roomTypeId: Number(id),
        isActive: true,
        status: "VACANT_CLEAN",

        bookings: {
          none: {
            status: {
              in: CURRENT_BLOCKING_BOOKING_STATUSES,
            },
            AND: [
              {
                checkIn: {
                  lt: dates.end,
                },
              },
              {
                checkOut: {
                  gt: dates.start,
                },
              },
            ],
          },
        },
      },
      select: {
        id: true,
      },
    });

    if (!availableRoom) {
      return bad(res, "Không còn phòng trống cho loại phòng này.", 400);
    }

    return success(
      res,
      {
        roomId: availableRoom.id,
      },
      "OK",
      200,
    );
  } catch (e) {
    logger.error(
      {
        err: e,
        userId: req.user?.id,
        roomTypeId: req.params?.id,
        checkIn: req.query?.checkIn,
        checkOut: req.query?.checkOut,
      },
      "Get available room for room type failed",
    );

    return bad(res, "Có lỗi xảy ra", 500);
  }
}
