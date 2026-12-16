import { prisma } from "../config/prisma.js";
import { presentRoomType, roomTypeInclude } from "../presenters/room-type.presenter.js";
import { CURRENT_BLOCKING_BOOKING_STATUSES } from "../constants/room.constants.js";
import { parseAvailabilityDates } from "../validators/room.validator.js";
import { calculateRoomTypeAutoDiscount } from "./promotion.service.js";
import baseLogger from "../utils/logger.js";
import { normalizeIdArray } from "../utils/normalize-id-array.js";
import { buildOffsetMeta } from "../utils/pagination.js";
import { AppError } from "../utils/app-error.js";
import {
  cleanupCloudinaryImages,
  uploadRoomTypeImages,
} from "../integrations/cloudinary.js";

export class RoomTypeImageUploadError extends AppError {
  constructor(cause) {
    super("ROOM_TYPE_IMAGE_UPLOAD_FAILED", "Image upload failed", 500, { cause, expose: true });
    this.name = "RoomTypeImageUploadError";
  }
}

export async function executeRoomTypeImageWrite({
  files = [],
  write,
  onCompensationFailure,
}) {
  let uploadedImages;
  try {
    uploadedImages = await uploadRoomTypeImages(files);
  } catch (error) {
    throw new RoomTypeImageUploadError(error);
  }

  try {
    return await write(uploadedImages);
  } catch (error) {
    try {
      await cleanupCloudinaryImages(uploadedImages.map((image) => image.publicId));
    } catch (cleanupError) {
      onCompensationFailure?.(cleanupError, uploadedImages.length);
    }
    throw error;
  }
}

export async function cleanupReplacedRoomTypeImages(publicIds, onCleanupFailure) {
  try {
    await cleanupCloudinaryImages(publicIds);
  } catch (error) {
    onCleanupFailure?.(error, publicIds.filter(Boolean).length);
  }
}

// ---------------------------------------------------------------------------
// Admin CRUD
// ---------------------------------------------------------------------------

const logger = baseLogger.child({
  module: "RoomTypeService",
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


export async function createRoomType({ body = {}, files = [], userId } = {}) {
  const {
    name,
    basePrice,
    capacity = 2,
    description,
    amenities,
  } = body;

  const normalizedName = typeof name === "string" ? name.trim() : "";

  const normalizedDescription =
    typeof description === "string" ? description.trim() : "";

  const price = Number(basePrice);
  const capacityNumber = Number(capacity);

  if (!normalizedName) {
    throw new AppError("ROOM_TYPE_INVALID", "Name is required", 400);
  }

  if (!normalizedDescription) {
    throw new AppError("ROOM_TYPE_INVALID", "Description is required", 400);
  }

  if (
    basePrice === undefined ||
    basePrice === null ||
    basePrice === "" ||
    !Number.isFinite(price)
  ) {
    throw new AppError("ROOM_TYPE_INVALID", "Base price is required", 400);
  }

  if (!Number.isInteger(capacityNumber) || capacityNumber < 1) {
    throw new AppError("ROOM_TYPE_INVALID", "Capacity is invalid", 400);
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
    throw new AppError("ROOM_TYPE_CONFLICT", "Room type already exists", 409);
  }

  if (!amenitiesValid) {
    throw new AppError("AMENITY_NOT_FOUND", "Amenity not found", 404);
  }

  const roomTypeId = await executeRoomTypeImageWrite({
    files: files,
    write: (uploadedImages) => prisma.$transaction(async (tx) => {
      const transactionDuplicate = await tx.roomType.findFirst({
        where: {
          name: normalizedName,
          isActive: true,
        },
      });

      if (transactionDuplicate) {
        throw new AppError("ROOM_TYPE_CONFLICT", "Room type already exists", 409);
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
          userId: userId,
          imageCount,
        },
        "Cleanup uploaded room type images after create failure failed",
      );
    },
  });

  const created = await getCompleteRoomType(roomTypeId);

  return presentRoomType(created);
}

export async function listRoomTypes({ search = "", page, limit, skip }) {
  const q = String(search || "").trim();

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

  return {
    items: items.map(presentRoomType),
    pagination: buildOffsetMeta({ page, limit, total }),
  };
}

export async function getRoomType(rawId) {
  const id = parseId(rawId);

  if (!id) {
    throw new AppError("ROOM_TYPE_INVALID", "ID không hợp lệ", 400);
  }

  const roomType = await getCompleteRoomType(id);

  if (!roomType) {
    throw new AppError("ROOM_TYPE_NOT_FOUND", "Không tìm thấy loại phòng", 404);
  }

  return presentRoomType(roomType);
}

export async function updateRoomType(rawId, { body = {}, files = [], userId } = {}) {
  const id = parseId(rawId);

  if (!id) {
    throw new AppError("ROOM_TYPE_INVALID", "ID không hợp lệ", 400);
  }

  const {
    name,
    basePrice,
    capacity,
    description,
    amenities,
    imageIds,
    isActive,
  } = body;

  if (isActive !== undefined) {
    throw new AppError("ROOM_TYPE_INVALID", "isActive cannot be changed through this endpoint", 400);
  }

  const existing = await getCompleteRoomType(id);

  if (!existing) {
    throw new AppError("ROOM_TYPE_NOT_FOUND", "Room type not found", 404);
  }

  const normalizedName = name == null ? null : String(name).trim();

  const normalizedDescription =
    description == null ? null : String(description).trim();

  const price = basePrice == null ? null : Number(basePrice);

  const capacityNumber = capacity == null ? null : Number(capacity);

  if (name != null && !normalizedName) {
    throw new AppError("ROOM_TYPE_INVALID", "Name is invalid", 400);
  }

  if (description != null && !normalizedDescription) {
    throw new AppError("ROOM_TYPE_INVALID", "Description is invalid", 400);
  }

  if (basePrice != null && (basePrice === "" || !Number.isFinite(price))) {
    throw new AppError("ROOM_TYPE_INVALID", "Base price is invalid", 400);
  }

  if (
    capacity != null &&
    (!Number.isInteger(capacityNumber) || capacityNumber < 1)
  ) {
    throw new AppError("ROOM_TYPE_INVALID", "Capacity is invalid", 400);
  }

  const keepIds = uniqueIds(imageIds);

  const replaceAmenities = amenities !== undefined;

  const desiredAmenityIds = replaceAmenities ? uniqueIds(amenities) : [];

  const replaceImages =
    imageIds !== undefined || (files.length || 0) > 0;

  if (imageIds !== undefined) {
    const existingIds = new Set(existing.images.map((image) => image.id));

    if (keepIds.some((imageId) => !existingIds.has(imageId))) {
      throw new AppError("ROOM_TYPE_INVALID", "imageIds contains an unknown RoomType image", 400);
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
      throw new AppError("ROOM_TYPE_CONFLICT", "Room type already exists", 409);
    }
  }

  if (
    replaceAmenities &&
    !(await validateAmenities(prisma, desiredAmenityIds))
  ) {
    throw new AppError("AMENITY_NOT_FOUND", "Amenity not found", 404);
  }

  const removedImages = replaceImages
    ? existing.images.filter((image) => !keepIds.includes(image.id))
    : [];

  await executeRoomTypeImageWrite({
    files: files,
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
          throw new AppError("ROOM_TYPE_CONFLICT", "Room type already exists", 409);
        }
      }

      if (
        replaceAmenities &&
        !(await validateAmenities(tx, desiredAmenityIds))
      ) {
        throw new AppError("AMENITY_NOT_FOUND", "Amenity not found", 404);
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
          userId: userId,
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
            userId: userId,
            roomTypeId: id,
            imageCount,
          },
          "Cleanup removed room type images failed",
        );
      },
    );
  }

  const updated = await getCompleteRoomType(id);

  return presentRoomType(updated);
}

export async function deactivateRoomType(rawId) {
  const id = parseId(rawId);

  if (!id) {
    throw new AppError("ROOM_TYPE_INVALID", "ID không hợp lệ", 400);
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
    throw new AppError("ROOM_TYPE_NOT_FOUND", "Room type not found", 404);
  }

  const roomCount = await prisma.room.count({
    where: {
      roomTypeId: id,
    },
  });

  if (roomCount > 0) {
    throw new AppError("ROOM_TYPE_CONFLICT", `Không thể xóa loại phòng: còn ${roomCount} phòng đang sử dụng`, 409);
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

  return;
}

// ---------------------------------------------------------------------------
// Public (customer-facing)
// ---------------------------------------------------------------------------

export async function listPublicRoomTypes(query = {}, { page, limit, skip }) {
  const { q, capacity, sort, sortBy, sortOrder } = query;

  const capacityNum =
    capacity && !isNaN(Number(capacity)) ? Number(capacity) : undefined;

  if (
    capacity !== undefined &&
    (!Number.isInteger(capacityNum) || capacityNum < 1)
  ) {
    throw new AppError("ROOM_TYPE_INVALID", "Capacity is invalid", 400);
  }

  const dates = parseAvailabilityDates(query);

  if (dates.error) {
    throw new AppError("ROOM_TYPE_INVALID", dates.error, 400);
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
    throw new AppError("ROOM_TYPE_INVALID", "sortBy is invalid", 400);
  }

  const requestedSortOrder =
    sort === "price-desc" ? "desc" : String(sortOrder || "asc").toLowerCase();

  if (!["asc", "desc"].includes(requestedSortOrder)) {
    throw new AppError("ROOM_TYPE_INVALID", "sortOrder is invalid", 400);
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

  return { items, pagination: buildOffsetMeta({ page, limit, total }) };
}

export async function getPublicRoomType(rawId) {
  const id = Number(rawId);

  if (!id) {
    throw new AppError("ROOM_TYPE_INVALID", "Thiếu ID loại phòng", 400);
  }

  const roomType = await prisma.roomType.findFirst({
    where: {
      id,
      isActive: true,
    },
    include: roomTypeInclude,
  });

  if (!roomType) {
    throw new AppError("ROOM_TYPE_NOT_FOUND", "Không tìm thấy loại phòng", 404);
  }

  const { discountAmount } = await calculateRoomTypeAutoDiscount({
    basePrice: Number(roomType.basePrice ?? 0),
  });

  const data = presentRoomType(roomType, {
    discount: Number(discountAmount ?? 0),
    discountAmount: Number(discountAmount ?? 0),
  });

  return data;
}

export async function findAvailableRoomOfType(rawId, query = {}) {
  const { checkIn, checkOut } = query;
  const id = rawId;

  if (!id || !checkIn || !checkOut) {
    throw new AppError("ROOM_TYPE_INVALID", "Thiếu thông tin ID, ngày đến, ngày đi.", 400);
  }

  const dates = parseAvailabilityDates({
    checkIn,
    checkOut,
  });

  if (dates.error) {
    throw new AppError("ROOM_TYPE_INVALID", dates.error, 400);
  }

  const roomType = await prisma.roomType.findFirst({
    where: {
      id: Number(id),
      isActive: true,
    },
  });

  if (!roomType) {
    throw new AppError("ROOM_TYPE_NOT_FOUND", "Room type not found", 404);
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
    throw new AppError("ROOM_TYPE_INVALID", "Không còn phòng trống cho loại phòng này.", 400);
  }

  return { roomId: availableRoom.id };
}
