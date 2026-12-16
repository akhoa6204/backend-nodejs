const DISCOUNT_TYPES = new Set(["PERCENTAGE", "FIXED_AMOUNT"]);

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
  };
}
