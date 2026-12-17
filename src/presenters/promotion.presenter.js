const localDate = (value) => value instanceof Date
  ? value.toISOString().slice(0, 10)
  : String(value).slice(0, 10);

/** Display status: ACTIVE, UPCOMING, SOLD_OUT, EXPIRED or DISABLED. */
export function promotionStatus(promotion, now = new Date()) {
  if (promotion.active === false) return "DISABLED";
  const today = now.toISOString().slice(0, 10);
  if (localDate(promotion.endDate) < today) return "EXPIRED";
  if (localDate(promotion.startDate) > today) return "UPCOMING";
  if (promotion.quotaTotal > 0 && promotion.quotaUsed >= promotion.quotaTotal) return "SOLD_OUT";
  return "ACTIVE";
}

export function promotionResponse(promotion) {
  if (!promotion) return null;
  return {
    id: promotion.id,
    name: promotion.name,
    description: promotion.description,
    code: promotion.code,
    discountType: promotion.discountType,
    discountValue: Number(promotion.discountValue),
    startDate: localDate(promotion.startDate),
    endDate: localDate(promotion.endDate),
    active: promotion.active,
    autoApplied: promotion.autoApplied,
    priority: promotion.priority,
    stackable: promotion.stackable,
    quotaUsed: promotion.quotaUsed,
    quotaTotal: promotion.quotaTotal,
    scope: promotion.scope,
    minTotal: promotion.minTotal == null ? null : Number(promotion.minTotal),
    maxDiscountAmount: promotion.maxDiscountAmount == null
      ? null
      : Number(promotion.maxDiscountAmount),
    roomTypeIds: Array.isArray(promotion.roomTypeIds) ? promotion.roomTypeIds : null,
    minNights: promotion.minNights ?? null,
    minAdvanceDays: promotion.minAdvanceDays ?? null,
    maxAdvanceDays: promotion.maxAdvanceDays ?? null,
    giftServiceId: promotion.giftServiceId ?? null,
    status: promotionStatus(promotion),
  };
}
