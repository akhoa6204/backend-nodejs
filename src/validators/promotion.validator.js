const DISCOUNT_TYPES = new Set(["PERCENTAGE", "FIXED_AMOUNT", "FREE_NIGHTS", "FIXED_PRICE", "FREE_SERVICE"]);

const optionalInt = (value, min, max) => {
  if (value == null || value === "") return { value: null, ok: true };
  const number = Number(value);
  return { value: number, ok: Number.isInteger(number) && number >= min && number <= max };
};

const SCOPES = new Set(["ROOM", "SERVICE", "INVOICE"]);

const dateOnly = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function validatePromotion(input) {
  const errors = [];
  if (!String(input.name ?? "").trim()) errors.push("name is required");
  if (!String(input.description ?? "").trim()) errors.push("description is required");
  if (!DISCOUNT_TYPES.has(input.discountType)) errors.push("discountType is invalid");
  if (!(Number(input.discountValue) > 0)) errors.push("discountValue must be greater than 0");

  const startDate = dateOnly(input.startDate);
  const endDate = dateOnly(input.endDate);
  if (!startDate) errors.push("startDate is required and must be YYYY-MM-DD");
  if (!endDate) errors.push("endDate is required and must be YYYY-MM-DD");
  if (startDate && endDate && startDate > endDate) errors.push("startDate must not be after endDate");

  const priority = Number(input.priority);
  if (!Number.isInteger(priority) || priority < 1 || priority > 100)
    errors.push("priority must be an integer from 1 to 100");

  const quotaTotal = Number(input.quotaTotal);
  if (!Number.isInteger(quotaTotal) || quotaTotal < 1)
    errors.push("quotaTotal must be an integer greater than or equal to 1");
  if (!SCOPES.has(input.scope)) errors.push("scope is invalid");
  if (input.minTotal != null && Number(input.minTotal) < 0)
    errors.push("minTotal must be greater than or equal to 0");
  if (input.maxDiscountAmount != null && Number(input.maxDiscountAmount) < 0)
    errors.push("maxDiscountAmount must be greater than or equal to 0");
  if (input.discountType === "PERCENTAGE" && Number(input.discountValue) > 100)
    errors.push("discountValue must be at most 100 for PERCENTAGE");
  if (["FREE_NIGHTS", "FREE_SERVICE"].includes(input.discountType) && !Number.isInteger(Number(input.discountValue)))
    errors.push("discountValue must be a whole number of nights or units");
  if (input.discountType === "FREE_SERVICE" && !(Number(input.giftServiceId) > 0))
    errors.push("giftServiceId is required for FREE_SERVICE");
  for (const [field, min, max] of [["minNights", 1, 60], ["minAdvanceDays", 0, 365], ["maxAdvanceDays", 0, 365]])
    if (!optionalInt(input[field], min, max).ok) errors.push(`${field} must be an integer from ${min} to ${max}`);
  if (input.discountType === "FREE_NIGHTS" && input.minNights != null && Number(input.discountValue) >= Number(input.minNights))
    errors.push("free nights must be fewer than minNights");
  if (input.roomTypeIds != null && (!Array.isArray(input.roomTypeIds) || input.roomTypeIds.some((id) => !(Number.isInteger(Number(id)) && Number(id) > 0))))
    errors.push("roomTypeIds must be a list of room type ids");

  return { errors, startDate, endDate };
}

export function promotionDataFrom(input, dates) {
  return {
    name: String(input.name).trim(),
    description: String(input.description).trim(),
    code: String(input.code ?? "").trim() || null,
    discountType: input.discountType,
    discountValue: Number(input.discountValue),
    startDate: dates.startDate,
    endDate: dates.endDate,
    autoApplied: Boolean(input.autoApplied),
    priority: Number(input.priority),
    stackable: Boolean(input.stackable),
    quotaTotal: Number(input.quotaTotal),
    scope: input.scope,
    minTotal: input.minTotal == null ? null : Number(input.minTotal),
    maxDiscountAmount: input.maxDiscountAmount == null
      ? null
      : Number(input.maxDiscountAmount),
    roomTypeIds: Array.isArray(input.roomTypeIds) && input.roomTypeIds.length ? input.roomTypeIds.map(Number) : null,
    minNights: optionalInt(input.minNights, 1, 60).value,
    minAdvanceDays: optionalInt(input.minAdvanceDays, 0, 365).value,
    maxAdvanceDays: optionalInt(input.maxAdvanceDays, 0, 365).value,
    giftServiceId: input.discountType === "FREE_SERVICE" ? Number(input.giftServiceId) : null,
  };
}
