import { prisma } from "../config/prisma.js";
import { success, bad } from "../utils/response.js";
import { parsePageLimit, buildOffsetMeta } from "../utils/pagination.js";
import { normalizeIdArray } from "../utils/normalize-id-array.js";
import {
  presentRoomType,
  roomTypeInclude,
} from "../contracts/room-type.contract.js";
import {
  cleanupReplacedRoomTypeImages,
  executeRoomTypeImageWrite,
  RoomTypeImageUploadError,
} from "../services/room-type.service.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({
  module: "AdminRoomTypeController",
});

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const uniqueIds = (value) => [...new Set(normalizeIdArray(value))];

async function validateAmenities(client, amenityIds) {
  if (!amenityIds.length) {
    return true;
  }

  const count = await client.amenity.count({
    where: {
      id: {
        in: amenityIds,
      },
    },
  });

  return count === amenityIds.length;
}

const getCompleteRoomType = (id, client = prisma) =>
  client.roomType.findFirst({
    where: {
      id,
      isActive: true,
    },
    include: roomTypeInclude,
  });

export async function create(req, res) {
  try {
    const {
      name,
      basePrice,
      capacity = 2,
      description,
      amenities,
    } = req.body || {};

    const normalizedName = typeof name === "string" ? name.trim() : "";

    const normalizedDescription =
      typeof description === "string" ? description.trim() : "";

    const price = Number(basePrice);
    const capacityNumber = Number(capacity);

    if (!normalizedName) {
      return bad(res, "Name is required", 400);
    }

    if (!normalizedDescription) {
      return bad(res, "Description is required", 400);
    }

    if (
      basePrice === undefined ||
      basePrice === null ||
      basePrice === "" ||
      !Number.isFinite(price)
    ) {
      return bad(res, "Base price is required", 400);
    }

    if (!Number.isInteger(capacityNumber) || capacityNumber < 1) {
      return bad(res, "Capacity is invalid", 400);
    }

    const amenityIds = uniqueIds(amenities);

    const [duplicate, amenitiesValid] = await Promise.all([
      prisma.roomType.findFirst({
        where: {
          name: normalizedName,
          isActive: true,
        },
      }),

      validateAmenities(prisma, amenityIds),
    ]);

    if (duplicate) {
      return bad(res, "Room type already exists", 409);
    }

    if (!amenitiesValid) {
      return bad(res, "Amenity not found", 404);
    }

    const roomTypeId = await executeRoomTypeImageWrite({
      files: req.files || [],
      write: (uploadedImages) => prisma.$transaction(async (tx) => {
        const transactionDuplicate = await tx.roomType.findFirst({
          where: {
            name: normalizedName,
            isActive: true,
          },
        });

        if (transactionDuplicate) {
          throw new Error("ROOM_TYPE_DUPLICATE");
        }

        const rt = await tx.roomType.create({
          data: {
            name: normalizedName,
            basePrice: price,
            capacity: capacityNumber,
            description: normalizedDescription,
          },
        });

        if (amenityIds.length) {
          await tx.roomTypeAmenity.createMany({
            data: amenityIds.map((amenityId) => ({
              roomTypeId: rt.id,
              amenityId,
            })),
            skipDuplicates: true,
          });
        }

        if (uploadedImages.length) {
          await tx.roomTypeImage.createMany({
            data: uploadedImages.map((image, index) => ({
              roomTypeId: rt.id,
              url: image.url,
              publicId: image.publicId,
              alt: image.alt,
              isPrimary: index === 0,
            })),
          });
        }

        return rt.id;
      }),
      onCompensationFailure: (cleanupError, imageCount) => {
        logger.warn(
          {
            err: cleanupError,
            userId: req.user?.id,
            imageCount,
          },
          "Cleanup uploaded room type images after create failure failed",
        );
      },
    });

    const created = await getCompleteRoomType(roomTypeId);

    return success(res, presentRoomType(created), "Tạo loại phòng thành công");
  } catch (error) {
    if (error instanceof RoomTypeImageUploadError) {
      logger.error(
        { err: error.cause, userId: req.user?.id, fileCount: req.files?.length || 0 },
        "Upload room type images failed",
      );
      return bad(res, "Image upload failed", 500);
    }
    if (error?.message === "ROOM_TYPE_DUPLICATE") {
      return bad(res, "Room type already exists", 409);
    }

    if (error?.message === "AMENITY_NOT_FOUND") {
      return bad(res, "Amenity not found", 404);
    }

    logger.error(
      {
        err: error,
        userId: req.user?.id,
        capacity: req.body?.capacity,
        amenityCount: uniqueIds(req.body?.amenities).length,
        fileCount: req.files?.length || 0,
      },
      "Create room type failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function list(req, res) {
  try {
    const q = String(req.query.q || "").trim();

    const { page, limit, skip } = parsePageLimit(req, {
      defaultLimit: 10,
    });

    const where = {
      isActive: true,

      ...(q
        ? {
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
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.roomType.findMany({
        where,
        orderBy: {
          id: "desc",
        },
        select: {
          id: true,
          name: true,
          basePrice: true,
          capacity: true,
          description: true,
          isActive: true,

          amenities: {
            include: {
              amenity: {
                select: {
                  id: true,
                  code: true,
                  label: true,
                },
              },
            },
          },

          images: {
            select: {
              id: true,
              url: true,
              publicId: true,
              alt: true,
              isPrimary: true,
            },
            orderBy: [
              {
                isPrimary: "desc",
              },
              {
                id: "asc",
              },
            ],
          },
        },
        skip,
        take: limit,
      }),

      prisma.roomType.count({
        where,
      }),
    ]);

    const normalizedItems = items.map(presentRoomType);

    return success(
      res,
      normalizedItems,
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
    const id = parseId(req.params.id);

    if (!id) {
      return bad(res, "ID không hợp lệ", 400);
    }

    const roomType = await getCompleteRoomType(id);

    if (!roomType) {
      return bad(res, "Không tìm thấy loại phòng", 404);
    }

    return success(res, presentRoomType(roomType));
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomTypeId: req.params?.id,
      },
      "Get room type failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function update(req, res) {
  try {
    const id = parseId(req.params.id);

    if (!id) {
      return bad(res, "ID không hợp lệ", 400);
    }

    const {
      name,
      basePrice,
      capacity,
      description,
      amenities,
      imageIds,
      isActive,
    } = req.body || {};

    if (isActive !== undefined) {
      return bad(res, "isActive cannot be changed through this endpoint", 400);
    }

    const existing = await getCompleteRoomType(id);

    if (!existing) {
      return bad(res, "Room type not found", 404);
    }

    const normalizedName = name == null ? null : String(name).trim();

    const normalizedDescription =
      description == null ? null : String(description).trim();

    const price = basePrice == null ? null : Number(basePrice);

    const capacityNumber = capacity == null ? null : Number(capacity);

    if (name != null && !normalizedName) {
      return bad(res, "Name is invalid", 400);
    }

    if (description != null && !normalizedDescription) {
      return bad(res, "Description is invalid", 400);
    }

    if (basePrice != null && (basePrice === "" || !Number.isFinite(price))) {
      return bad(res, "Base price is invalid", 400);
    }

    if (
      capacity != null &&
      (!Number.isInteger(capacityNumber) || capacityNumber < 1)
    ) {
      return bad(res, "Capacity is invalid", 400);
    }

    const keepIds = uniqueIds(imageIds);

    const replaceAmenities = amenities !== undefined;

    const desiredAmenityIds = replaceAmenities ? uniqueIds(amenities) : [];

    const replaceImages =
      imageIds !== undefined || (req.files?.length || 0) > 0;

    if (imageIds !== undefined) {
      const existingIds = new Set(existing.images.map((image) => image.id));

      if (keepIds.some((imageId) => !existingIds.has(imageId))) {
        return bad(res, "imageIds contains an unknown RoomType image", 400);
      }
    }

    if (normalizedName && normalizedName !== existing.name) {
      const duplicate = await prisma.roomType.findFirst({
        where: {
          name: normalizedName,
          isActive: true,
          id: {
            not: id,
          },
        },
      });

      if (duplicate) {
        return bad(res, "Room type already exists", 409);
      }
    }

    if (
      replaceAmenities &&
      !(await validateAmenities(prisma, desiredAmenityIds))
    ) {
      return bad(res, "Amenity not found", 404);
    }

    const removedImages = replaceImages
      ? existing.images.filter((image) => !keepIds.includes(image.id))
      : [];

    await executeRoomTypeImageWrite({
      files: req.files || [],
      write: (newImages) => prisma.$transaction(async (tx) => {
        if (normalizedName && normalizedName !== existing.name) {
          const duplicate = await tx.roomType.findFirst({
            where: {
              name: normalizedName,
              isActive: true,
              id: {
                not: id,
              },
            },
          });

          if (duplicate) {
            throw new Error("ROOM_TYPE_DUPLICATE");
          }
        }

        if (
          replaceAmenities &&
          !(await validateAmenities(tx, desiredAmenityIds))
        ) {
          throw new Error("AMENITY_NOT_FOUND");
        }

        await tx.roomType.update({
          where: {
            id,
          },

          data: {
            ...(normalizedName != null
              ? {
                  name: normalizedName,
                }
              : {}),

            ...(price != null
              ? {
                  basePrice: price,
                }
              : {}),

            ...(capacityNumber != null
              ? {
                  capacity: capacityNumber,
                }
              : {}),

            ...(normalizedDescription != null
              ? {
                  description: normalizedDescription,
                }
              : {}),
          },
        });

        if (replaceAmenities) {
          await tx.roomTypeAmenity.deleteMany({
            where: {
              roomTypeId: id,
            },
          });

          if (desiredAmenityIds.length) {
            await tx.roomTypeAmenity.createMany({
              data: desiredAmenityIds.map((amenityId) => ({
                roomTypeId: id,
                amenityId,
              })),

              skipDuplicates: true,
            });
          }
        }

        if (replaceImages) {
          if (keepIds.length) {
            await tx.roomTypeImage.deleteMany({
              where: {
                roomTypeId: id,

                id: {
                  notIn: keepIds,
                },
              },
            });
          } else {
            await tx.roomTypeImage.deleteMany({
              where: {
                roomTypeId: id,
              },
            });
          }

          if (newImages.length) {
            await tx.roomTypeImage.createMany({
              data: newImages.map((image) => ({
                roomTypeId: id,
                url: image.url,
                publicId: image.publicId,
                alt: image.alt,
                isPrimary: false,
              })),

              skipDuplicates: true,
            });
          }

          const remainingImages = await tx.roomTypeImage.findMany({
            where: {
              roomTypeId: id,
            },

            select: {
              id: true,
            },

            orderBy: {
              id: "asc",
            },
          });

          if (remainingImages.length) {
            await tx.roomTypeImage.updateMany({
              where: {
                roomTypeId: id,
              },

              data: {
                isPrimary: false,
              },
            });

            await tx.roomTypeImage.update({
              where: {
                id: remainingImages[0].id,
              },

              data: {
                isPrimary: true,
              },
            });
          }
        }
      }),
      onCompensationFailure: (cleanupError, imageCount) => {
        logger.warn(
          {
            err: cleanupError,
            userId: req.user?.id,
            roomTypeId: id,
            imageCount,
          },
          "Cleanup newly uploaded room type images after update failure failed",
        );
      },
    });

    if (removedImages.length) {
      await cleanupReplacedRoomTypeImages(
        removedImages.map((image) => image.publicId),
        (cleanupError, imageCount) => {
          logger.warn(
            {
              err: cleanupError,
              userId: req.user?.id,
              roomTypeId: id,
              imageCount,
            },
            "Cleanup removed room type images failed",
          );
        },
      );
    }

    const updated = await getCompleteRoomType(id);

    return success(
      res,
      presentRoomType(updated),
      "Cập nhật loại phòng thành công",
    );
  } catch (error) {
    if (error instanceof RoomTypeImageUploadError) {
      logger.error(
        { err: error.cause, userId: req.user?.id, roomTypeId: req.params?.id, fileCount: req.files?.length || 0 },
        "Upload room type images failed",
      );
      return bad(res, "Image upload failed", 500);
    }
    if (error?.message === "ROOM_TYPE_DUPLICATE") {
      return bad(res, "Room type already exists", 409);
    }

    if (error?.message === "AMENITY_NOT_FOUND") {
      return bad(res, "Amenity not found", 404);
    }

    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomTypeId: req.params?.id,
        capacity: req.body?.capacity,
        amenityCount: uniqueIds(req.body?.amenities).length,
        fileCount: req.files?.length || 0,
      },
      "Update room type failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function remove(req, res) {
  try {
    const id = parseId(req.params.id);

    if (!id) {
      return bad(res, "ID không hợp lệ", 400);
    }

    const roomType = await prisma.roomType.findFirst({
      where: {
        id,
        isActive: true,
      },

      select: {
        id: true,
        isActive: true,
      },
    });

    if (!roomType) {
      return bad(res, "Room type not found", 404);
    }

    const roomCount = await prisma.room.count({
      where: {
        roomTypeId: id,
      },
    });

    if (roomCount > 0) {
      return bad(
        res,
        `Không thể xóa loại phòng: còn ${roomCount} phòng đang sử dụng`,
        409,
      );
    }

    await prisma.roomType.update({
      where: {
        id,
      },

      data: {
        isActive: false,
        updatedAt: new Date(),
      },
    });

    return success(res, null, "Xóa loại phòng thành công");
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        roomTypeId: req.params?.id,
      },
      "Delete room type failed",
    );

    return bad(res, "Internal server error", 500);
  }
}
