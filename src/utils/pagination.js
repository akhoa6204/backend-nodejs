export const parsePageLimit = (
  req,
  { maxLimit = 100, defaultLimit = 20 } = {}
) => {
  const page = Math.max(1, parseInt(req.query.page ?? "1", 10) || 1);
  const limitRaw =
    parseInt(req.query.limit ?? `${defaultLimit}`, 10) || defaultLimit;
  const limit = Math.min(Math.max(1, limitRaw), maxLimit);
  const skip = (page - 1) * limit;
  return { page, limit, skip };
};

export const parsePageLimitQuery = (
  query = {},
  {
    defaultPage = 1,
    defaultLimit = 20,
    maxLimit = 100,
    allowNumber = false,
    coerceNumber = false,
    pageBase = 1,
    createError = ({ field, reason }) => new TypeError(
      reason === "MAX_EXCEEDED"
        ? `${field} must not exceed ${maxLimit}`
        : `${field} must be a positive integer`,
    ),
  } = {},
) => {
  const parsePositiveInteger = (field, fallback) => {
    const value = query[field];
    if (value === undefined) return fallback;
    const parsed = coerceNumber ? Number(value) : Number(String(value));
    const supportedType = coerceNumber
      || typeof value === "string"
      || (allowNumber && typeof value === "number");
    const minimum = field === "page" ? pageBase : 1;
    const lexicalMatch = coerceNumber
      || (minimum === 0 ? /^\d+$/ : /^[1-9]\d*$/).test(String(value));
    if (
      !supportedType
      || !lexicalMatch
      || !Number.isSafeInteger(parsed)
      || parsed < minimum
    ) {
      throw createError({ field, reason: "INVALID_POSITIVE_INTEGER", maxLimit });
    }
    return parsed;
  };

  const page = parsePositiveInteger("page", defaultPage);
  const limit = parsePositiveInteger("limit", defaultLimit);
  if (limit > maxLimit) {
    throw createError({ field: "limit", reason: "MAX_EXCEEDED", maxLimit });
  }
  return { page, limit, skip: (page - pageBase) * limit };
};

export const buildOffsetMeta = ({ page, limit, total, pageBase = 1 }) => {
  const totalPages = Math.ceil(total / limit);
  return {
    page,
    limit,
    total,
    totalPages,
    hasPrev: page > pageBase,
    hasNext: page - pageBase + 1 < totalPages,
  };
};
