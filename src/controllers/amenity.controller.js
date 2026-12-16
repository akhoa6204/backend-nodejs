import { prisma } from "../config/prisma.js";
import { buildOffsetMeta, parsePageLimitQuery } from "../utils/pagination.js";
import { bad, success } from "../utils/response.js";
import baseLogger from "../utils/logger.js";

class AmenityQueryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AmenityQueryError";
    this.code = code;
  }
}

const parseAmenityPagination = (query) => parsePageLimitQuery(query, {
  defaultLimit: 50,
  maxLimit: 100,
  createError: ({ field, reason, maxLimit }) => new AmenityQueryError(
    `INVALID_${field.toUpperCase()}`,
    reason === "MAX_EXCEEDED"
      ? `limit must not exceed ${maxLimit}`
      : `${field} must be a positive integer`,
  ),
});

const logger = baseLogger.child({
  module: "AmenityController",
});

export async function list(req, res) {
  try {
    const { page, limit, skip } = parseAmenityPagination(req.query);
    const [items, total] = await Promise.all([
      prisma.amenity.findMany({
        select: { id: true, label: true },
        skip,
        take: limit,
        orderBy: { id: "asc" },
      }),
      prisma.amenity.count(),
    ]);

    return success(
      res,
      items.map((amenity) => ({
        id: String(amenity.id),
        label: amenity.label,
      })),
      "OK",
      200,
      buildOffsetMeta({ page, limit, total }),
    );
  } catch (error) {
    if (error instanceof AmenityQueryError) {
      return bad(res, error.message, 400);
    }
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        page: req.query?.page,
        limit: req.query?.limit,
      },
      "List amenities failed",
    );

    return bad(res, "Lỗi hệ thống", 500);
  }
}
