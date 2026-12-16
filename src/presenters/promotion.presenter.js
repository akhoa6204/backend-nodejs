const localDate = (value) => value instanceof Date
  ? value.toISOString().slice(0, 10)
  : String(value).slice(0, 10);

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
  };
}
