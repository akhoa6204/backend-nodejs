import { prisma } from "../config/prisma.js";
import { success, bad } from "../utils/response.js";
import { parsePageLimit, buildOffsetMeta } from "../utils/pagination.js";
import {
  promotionDataFrom,
  promotionResponse,
  validatePromotion,
} from "../contracts/promotion.contract.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({
  module: "PromotionController",
});

async function duplicateActiveCode(code, excludeId) {
  const normalized = String(code ?? "").trim();

  if (!normalized) {
    return false;
  }

  return Boolean(
    await prisma.promotion.findFirst({
      where: {
        code: {
          equals: normalized,
        },

        active: true,

        ...(excludeId
          ? {
              id: {
                not: excludeId,
              },
            }
          : {}),
      },

      select: {
        id: true,
      },
    }),
  );
}

export async function list(req, res) {
  try {
    const { page, limit, skip } = parsePageLimit(req, {
      defaultLimit: 10,
    });

    const q = String(req.query.q || "").trim();

    const where = {
      active: true,

      ...(q
        ? {
            OR: [
              {
                code: {
                  contains: q,
                },
              },
              {
                name: {
                  contains: q,
                },
              },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.promotion.findMany({
        where,

        orderBy: [
          {
            id: "desc",
          },
        ],

        skip,
        take: limit,
      }),

      prisma.promotion.count({
        where,
      }),
    ]);

    return success(
      res,
      items.map(promotionResponse),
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
      "List promotions failed",
    );

    return bad(res, "Internal error", 500);
  }
}

export async function getById(req, res) {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id < 1) {
      return bad(res, "Invalid promotion id", 400);
    }

    const promotion = await prisma.promotion.findFirst({
      where: {
        id,
        active: true,
      },
    });

    if (!promotion) {
      return bad(res, "Promotion not found", 404);
    }

    return success(res, promotionResponse(promotion));
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        promotionId: req.params?.id,
      },
      "Get promotion failed",
    );

    return bad(res, "Internal error", 500);
  }
}

export async function create(req, res) {
  try {
    const checked = validatePromotion(req.body || {});

    if (checked.errors.length) {
      return bad(res, "Validation failed", 400, checked.errors);
    }

    if (await duplicateActiveCode(req.body.code)) {
      return bad(res, "Promotion already exists", 409);
    }

    const promotion = await prisma.promotion.create({
      data: {
        ...promotionDataFrom(req.body, checked),
        active: true,
        quotaUsed: 0,
      },
    });

    return success(
      res,
      promotionResponse(promotion),
      "Promotion created successfully",
      201,
    );
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        discountType: req.body?.discountType,
        scope: req.body?.scope,
        autoApplied: req.body?.autoApplied,
      },
      "Create promotion failed",
    );

    return bad(res, "Internal error", 500);
  }
}

export async function update(req, res) {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id < 1) {
      return bad(res, "Invalid promotion id", 400);
    }

    const existing = await prisma.promotion.findFirst({
      where: {
        id,
        active: true,
      },
    });

    if (!existing) {
      return bad(res, "Promotion not found", 404);
    }

    const merged = {
      ...promotionResponse(existing),
      ...(req.body || {}),
    };

    const checked = validatePromotion(merged);

    if (checked.errors.length) {
      return bad(res, "Validation failed", 400, checked.errors);
    }

    if (Number(merged.quotaTotal) < existing.quotaUsed) {
      return bad(res, "quotaTotal cannot be lower than quotaUsed", 400);
    }

    if (await duplicateActiveCode(merged.code, id)) {
      return bad(res, "Promotion already exists", 409);
    }

    const promotion = await prisma.promotion.update({
      where: {
        id,
      },

      data: promotionDataFrom(merged, checked),
    });

    return success(
      res,
      promotionResponse(promotion),
      "Promotion updated successfully",
    );
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        promotionId: req.params?.id,
      },
      "Update promotion failed",
    );

    return bad(res, "Internal error", 500);
  }
}

export async function remove(req, res) {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id < 1) {
      return bad(res, "Invalid promotion id", 400);
    }

    const existing = await prisma.promotion.findFirst({
      where: {
        id,
        active: true,
      },
    });

    if (!existing) {
      return bad(res, "Promotion not found", 404);
    }

    await prisma.promotion.update({
      where: {
        id,
      },
      data: {
        active: false,
      },
    });

    return success(res, null, "Delete Promotion Successfully");
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        promotionId: req.params?.id,
      },
      "Delete promotion failed",
    );

    return bad(res, "Internal error", 500);
  }
}
