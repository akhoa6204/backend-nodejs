import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { buildOffsetMeta, parsePageLimitQuery } from "../utils/pagination.js";

const parseAmenityPagination = (query) => parsePageLimitQuery(query, {
  defaultLimit: 50,
  maxLimit: 100,
  createError: ({ field, reason, maxLimit }) => new AppError(
    `INVALID_${field.toUpperCase()}`,
    reason === "MAX_EXCEEDED"
      ? `limit must not exceed ${maxLimit}`
      : `${field} must be a positive integer`,
    400,
  ),
});

export async function listAmenities(query = {}) {
  const { page, limit, skip } = parseAmenityPagination(query);
  const [items, total] = await Promise.all([
    prisma.amenity.findMany({
      select: { id: true, label: true },
      skip,
      take: limit,
      orderBy: { id: "asc" },
    }),
    prisma.amenity.count(),
  ]);

  return {
    items: items.map((amenity) => ({ id: String(amenity.id), label: amenity.label })),
    pagination: buildOffsetMeta({ page, limit, total }),
  };
}
