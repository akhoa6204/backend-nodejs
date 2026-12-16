import { prisma } from "../config/prisma.js";
import { promotionResponse } from "../presenters/promotion.presenter.js";
import { promotionDataFrom, validatePromotion } from "../validators/promotion.validator.js";
import { AppError } from "../utils/app-error.js";
import { buildOffsetMeta } from "../utils/pagination.js";

const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
export function calculatePromotionDiscount(promotion, subtotal, { roomTypeDisplay = false } = {}) {
  const total = Number(subtotal);
  if (!promotion || !Number.isFinite(total) || total <= 0) return 0;
  const value = Number(promotion.discountValue);
  let discount = promotion.discountType === "PERCENTAGE"
    ? roundMoney((total * value) / 100)
    : value;
  const maximum = Number(promotion.maxDiscountAmount);
  if (
    promotion.maxDiscountAmount != null &&
    (roomTypeDisplay || maximum > 0)
  )
    discount = Math.min(discount, maximum);
  return roundMoney(Math.max(0, discount));
}

export async function findManualPromotion(code, now = new Date(), client = prisma) {
  const normalizedCode = String(code || "").trim();
  if (!normalizedCode) return null;
  const candidates = await client.promotion.findMany({
    where: {
      active: true,
      autoApplied: false,
      code: { equals: normalizedCode },
      startDate: { lte: now },
      endDate: { gte: now },
    },
    orderBy: [{ priority: "desc" }, { id: "asc" }],
  });
  return candidates.find(
    (item) => item.quotaTotal <= 0 || item.quotaUsed < item.quotaTotal,
  ) ?? null;
}

export async function findBookingAutoPromotion(now = new Date(), client = prisma) {
  const candidates = await client.promotion.findMany({
    where: {
      active: true,
      autoApplied: true,
      startDate: { lte: now },
      endDate: { gte: now },
    },
    orderBy: [{ priority: "desc" }, { id: "asc" }],
  });
  return candidates.find(
    (item) => item.quotaTotal <= 0 || item.quotaUsed < item.quotaTotal,
  ) ?? null;
}

export async function resolvePromotionForBooking({
  totalBefore,
  promoCode,
  now = new Date(),
  client = prisma,
}) {
  const subtotal = Number(totalBefore);
  const code = String(promoCode || "").trim();
  const manualPromotion = code
    ? await findManualPromotion(code, now, client)
    : null;
  if (code && !manualPromotion) {
    return {
      promoApplied: null, manualPromotion: null, autoPromotion: null,
      promotionDiscount: 0, autoDiscount: 0, discountAmount: 0,
      appliedPromoIds: [], reason: "Promotion has expired",
    };
  }
  const autoPromotion = !manualPromotion || manualPromotion.stackable
    ? await findBookingAutoPromotion(now, client)
    : null;
  const promotionDiscount = calculatePromotionDiscount(manualPromotion, subtotal);
  const autoDiscount = calculatePromotionDiscount(autoPromotion, subtotal);
  const discountAmount = roundMoney(Math.min(subtotal, promotionDiscount + autoDiscount));
  const appliedPromoIds = [manualPromotion?.id, autoPromotion?.id].filter(Boolean);
  return {
    promoApplied: manualPromotion ?? autoPromotion,
    manualPromotion, autoPromotion, promotionDiscount, autoDiscount,
    discountAmount, appliedPromoIds, reason: null,
  };
}

export async function calculateRoomTypeAutoDiscount({
  basePrice,
  startDate = new Date(),
  endDate = new Date(),
}) {
  const total = Number(basePrice);
  if (!Number.isFinite(total) || total <= 0 || !startDate || !endDate)
    return { discountAmount: 0, promotions: [] };
  const candidates = await prisma.promotion.findMany({
    where: {
      active: true,
      autoApplied: true,
      startDate: { lte: endDate },
      endDate: { gte: startDate },
    },
    orderBy: [{ priority: "asc" }, { id: "asc" }],
  });
  let discountAmount = 0;
  const promotions = [];
  for (const promotion of candidates) {
    if (promotion.quotaTotal > 0 && promotion.quotaUsed >= promotion.quotaTotal) continue;
    if (promotion.minTotal != null && total < Number(promotion.minTotal)) continue;
    const discount = calculatePromotionDiscount(promotion, total, { roomTypeDisplay: true });
    if (discount <= 0) continue;
    discountAmount += discount;
    promotions.push(promotion);
    if (!promotion.stackable) break;
  }
  return {
    discountAmount: roundMoney(Math.min(total, discountAmount)),
    promotions,
  };
}

// ---------------------------------------------------------------------------
// Admin CRUD
// ---------------------------------------------------------------------------

function parsePromotionId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) {
    throw new AppError("INVALID_PROMOTION_ID", "Invalid promotion id", 400);
  }
  return id;
}

async function findActivePromotionOrThrow(id) {
  const promotion = await prisma.promotion.findFirst({ where: { id, active: true } });
  if (!promotion) throw new AppError("PROMOTION_NOT_FOUND", "Promotion not found", 404);
  return promotion;
}

async function assertCodeAvailable(code, excludeId) {
  const normalized = String(code ?? "").trim();
  if (!normalized) return;
  const duplicate = await prisma.promotion.findFirst({
    where: {
      code: { equals: normalized },
      active: true,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  });
  if (duplicate) throw new AppError("PROMOTION_EXISTS", "Promotion already exists", 409);
}

function assertValid(checked) {
  if (checked.errors.length) {
    throw new AppError("VALIDATION_FAILED", "Validation failed", 400, { details: checked.errors });
  }
}

export async function listPromotions({ page, limit, skip, q = "" }) {
  const search = String(q || "").trim();
  const where = {
    active: true,
    ...(search
      ? { OR: [{ code: { contains: search } }, { name: { contains: search } }] }
      : {}),
  };
  const [items, total] = await Promise.all([
    prisma.promotion.findMany({ where, orderBy: [{ id: "desc" }], skip, take: limit }),
    prisma.promotion.count({ where }),
  ]);
  return {
    items: items.map(promotionResponse),
    pagination: buildOffsetMeta({ page, limit, total }),
  };
}

export async function getPromotion(rawId) {
  const id = parsePromotionId(rawId);
  return promotionResponse(await findActivePromotionOrThrow(id));
}

export async function createPromotion(body = {}) {
  const checked = validatePromotion(body);
  assertValid(checked);
  await assertCodeAvailable(body.code);
  const promotion = await prisma.promotion.create({
    data: { ...promotionDataFrom(body, checked), active: true, quotaUsed: 0 },
  });
  return promotionResponse(promotion);
}

export async function updatePromotion(rawId, body = {}) {
  const id = parsePromotionId(rawId);
  const existing = await findActivePromotionOrThrow(id);
  const merged = { ...promotionResponse(existing), ...body };
  const checked = validatePromotion(merged);
  assertValid(checked);
  if (Number(merged.quotaTotal) < existing.quotaUsed) {
    throw new AppError("QUOTA_BELOW_USED", "quotaTotal cannot be lower than quotaUsed", 400);
  }
  await assertCodeAvailable(merged.code, id);
  const promotion = await prisma.promotion.update({
    where: { id },
    data: promotionDataFrom(merged, checked),
  });
  return promotionResponse(promotion);
}

export async function deactivatePromotion(rawId) {
  const id = parsePromotionId(rawId);
  await findActivePromotionOrThrow(id);
  await prisma.promotion.update({ where: { id }, data: { active: false } });
}
