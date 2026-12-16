import { prisma } from "../config/prisma.js";
import { bad, success } from "../utils/response.js";
import { parsePageLimit, buildOffsetMeta } from "../utils/pagination.js";
import {
  CURRENT_BLOCKING_BOOKING_STATUSES,
  ROOM_STATUSES,
  parseAvailabilityDates,
  presentRoom,
  roomInclude,
} from "../contracts/room.contract.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({
  module: "AdminRoomController",
});

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const findActiveRoom = (id) =>
  prisma.room.findFirst({
    where: {
      id,
      isActive: true,
    },
    include: roomInclude,
  });

export async function create(req, res) {
  try {
    const { roomTypeId, name } = req.body || {};

    const normalizedName = typeof name === "string" ? name.trim() : "";

    const typeId = parseId(roomTypeId);

    if (!normalizedName) {
      return bad(res, "Name is required", 400);
    }

    if (!typeId) {
      return bad(res, "roomTypeId is required", 400);
    }

    const [duplicate, roomType] = await Promise.all([
      prisma.room.findFirst({
        where: {
          name: normalizedName,
          isActive: true,
        },
      }),

      prisma.roomType.findFirst({
        where: {
          id: typeId,
          isActive: true,
        },
      }),
    ]);

    if (duplicate) {
      return bad(res, "Room already exists", 409);
    }

    if (!roomType) {
      return bad(res, "Room type not found", 404);
    }

    const room = await prisma.room.create({
      data: {
        roomTypeId: typeId,
        name: normalizedName,
        status: "VACANT_CLEAN",
        isActive: true,
      },
      include: roomInclude,
    });

    return success(res, presentRoom(room), "Tạo phòng thành công");
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomTypeId: req.body?.roomTypeId,
      },
      "Create room failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function list(req, res) {
  try {
    const { q = "", roomTypeId } = req.query || {};

    const typeId = roomTypeId === undefined ? null : parseId(roomTypeId);

    if (roomTypeId !== undefined && !typeId) {
      return bad(res, "roomTypeId is invalid", 400);
    }

    const dates = parseAvailabilityDates(req.query);

    if (dates.error) {
      return bad(res, dates.error, 400);
    }

    const { page, limit, skip } = parsePageLimit(req, {
      defaultLimit: 10,
    });

    const where = {
      isActive: true,

      roomType: {
        isActive: true,
      },

      ...(String(q).trim()
        ? {
            name: {
              contains: String(q).trim(),
            },
          }
        : {}),

      ...(typeId
        ? {
            roomTypeId: typeId,
          }
        : {}),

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

    const [items, total] = await Promise.all([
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
      items.map(presentRoom),
      "OK",
      200,
      buildOffsetMeta({
        page,
        limit,
        total,
      }),
    );
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomTypeId: req.query?.roomTypeId,
        page: req.query?.page,
        limit: req.query?.limit,
        checkIn: req.query?.checkIn,
        checkOut: req.query?.checkOut,
      },
      "List rooms failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function getById(req, res) {
  try {
    const id = parseId(req.params.id);

    if (!id) {
      return bad(res, "ID is invalid", 400);
    }

    const room = await findActiveRoom(id);

    if (!room) {
      return bad(res, "Room not found", 404);
    }

    return success(res, presentRoom(room));
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomId: req.params?.id,
      },
      "Get room failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function update(req, res) {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return bad(res, "ID không hợp lệ", 400);
    }

    const current = await findActiveRoom(id);

    if (!current) {
      return bad(res, "Room not found", 404);
    }

    const { name, roomTypeId, status, isActive } = req.body || {};

    if (status !== undefined) {
      return bad(res, "Use the room status endpoint to change status", 400);
    }

    if (isActive !== undefined) {
      return bad(res, "isActive cannot be changed through this endpoint", 400);
    }

    const normalizedName = name == null ? null : String(name).trim();

    if (name != null && !normalizedName) {
      return bad(res, "Name is invalid", 400);
    }

    const typeId = roomTypeId == null ? null : parseId(roomTypeId);

    if (roomTypeId != null && !typeId) {
      return bad(res, "roomTypeId is invalid", 400);
    }

    if (normalizedName && normalizedName !== current.name) {
      const duplicate = await prisma.room.findFirst({
        where: {
          name: normalizedName,
          isActive: true,
          id: {
            not: id,
          },
        },
      });

      if (duplicate) {
        return bad(res, "Room already exists", 409);
      }
    }

    if (typeId) {
      const roomType = await prisma.roomType.findFirst({
        where: {
          id: typeId,
          isActive: true,
        },
      });

      if (!roomType) {
        return bad(res, "Room type not found", 404);
      }
    }

    const roomUpdate = {
      ...(normalizedName != null
        ? {
            name: normalizedName,
          }
        : {}),

      ...(typeId != null
        ? {
            roomTypeId: typeId,
          }
        : {}),
    };

    if (!Object.keys(roomUpdate).length) {
      return success(res, presentRoom(current), "Cập nhật phòng thành công");
    }

    const updated = await prisma.room.update({
      where: {
        id,
      },
      data: roomUpdate,
      include: roomInclude,
    });

    return success(res, presentRoom(updated), "Cập nhật phòng thành công");
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomId: req.params?.id,
        roomTypeId: req.body?.roomTypeId,
      },
      "Update room failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function remove(req, res) {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return bad(res, "ID không hợp lệ", 400);
    }

    const room = await prisma.room.findFirst({
      where: {
        id,
        isActive: true,
      },
    });

    if (!room) {
      return bad(res, "Room not found", 404);
    }

    await prisma.room.update({
      where: {
        id,
      },
      data: {
        isActive: false,
        updatedAt: new Date(),
      },
    });

    return success(res, null, "Xóa phòng thành công");
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomId: req.params?.id,
      },
      "Delete room failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function updateStatus(req, res) {
  try {
    const id = parseId(req.params.id);

    if (!id) {
      return bad(res, "ID is invalid", 400);
    }

    const bodyKeys = Object.keys(req.body || {});

    if (bodyKeys.length !== 1 || bodyKeys[0] !== "status") {
      return bad(res, "Only status can be changed through this endpoint", 400);
    }

    if (!ROOM_STATUSES.includes(req.body.status)) {
      return bad(res, "Room status is invalid", 400);
    }

    const current = await findActiveRoom(id);

    if (!current) {
      return bad(res, "Room not found", 404);
    }

    if (current.status === req.body.status) {
      return success(res, presentRoom(current), "Room status unchanged");
    }

    const updated = await prisma.room.update({
      where: {
        id,
      },
      data: {
        status: req.body.status,
        updatedAt: new Date(),
      },
      include: roomInclude,
    });

    return success(res, presentRoom(updated), "Room status updated");
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomId: req.params?.id,
        status: req.body?.status,
      },
      "Update room status failed",
    );

    return bad(res, "Internal server error", 500);
  }
}
