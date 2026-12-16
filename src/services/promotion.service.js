import { prisma } from "../config/prisma.js";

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
