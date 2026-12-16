import { Prisma } from "@prisma/client";
import { parsePageLimitQuery } from "../utils/pagination.js";

const EXTRA_SERVICE_TYPES = new Set(["SERVICE", "EXTRA_FEE"]);
const CREATE_FIELDS = new Set(["name", "description", "basePrice", "type"]);
const UPDATE_FIELDS = CREATE_FIELDS;
const MAX_EXTRA_SERVICE_PRICE = new Prisma.Decimal("99999999.99");

export class ExtraServiceReadError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ExtraServiceReadError";
    this.code = code;
  }
}

export function parseExtraServiceId(value) {
  const normalized = String(value);
  const id = Number(normalized);
  if (!/^[1-9]\d*$/.test(normalized) || !Number.isSafeInteger(id)) {
    throw new ExtraServiceReadError(
      "INVALID_ID",
      "Extra Service id must be a positive integer",
    );
  }
  return id;
}

export function parseExtraServiceListQuery(query = {}) {
  const pagination = parsePageLimitQuery(query, {
    defaultLimit: 10,
    maxLimit: 100,
    allowNumber: true,
    createError: ({ field, reason }) => new ExtraServiceReadError(
      `INVALID_${field.toUpperCase()}`,
      reason === "MAX_EXCEEDED"
        ? "limit must be between 1 and 100"
        : `${field} must be a positive integer`,
    ),
  });

  const type = query.type;
  if (type !== undefined && !EXTRA_SERVICE_TYPES.has(type)) {
    throw new ExtraServiceReadError(
      "INVALID_TYPE",
      "Extra Service type must be SERVICE or EXTRA_FEE",
    );
  }

  const q = typeof query.q === "string" ? query.q.trim() : "";
  return { ...pagination, q, type };
}

export function buildExtraServiceWhere({ q = "", type } = {}) {
  return {
    isActive: true,
    ...(type ? { type } : {}),
    ...(q ? { name: { contains: q } } : {}),
  };
}

export function presentExtraService(service) {
  return {
    id: service.id,
    name: service.name,
    description: service.description ?? null,
    basePrice: Number(service.price),
    type: service.type,
  };
}

export function mapExtraServiceReadError(error) {
  if (error instanceof ExtraServiceReadError) {
    const statuses = {
      INVALID_ID: 400,
      INVALID_PAGE: 400,
      INVALID_LIMIT: 400,
      INVALID_TYPE: 400,
      INVALID_BODY: 400,
      INVALID_NAME: 400,
      INVALID_DESCRIPTION: 400,
      INVALID_BASE_PRICE: 400,
      SERVICE_NOT_FOUND: 404,
      SERVICE_ALREADY_EXISTS: 409,
    };
    return { status: statuses[error.code] ?? 400, message: error.message };
  }
  return { status: 500, message: "Internal server error" };
}

function assertOnlyFields(body, allowedFields) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ExtraServiceReadError("INVALID_BODY", "Request body must be an object");
  }
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    throw new ExtraServiceReadError("INVALID_BODY", "Request body contains unsupported fields");
  }
}

function parseRequiredText(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new ExtraServiceReadError(
      field === "name" ? "INVALID_NAME" : "INVALID_DESCRIPTION",
      `${field} must be a nonblank string`,
    );
  }
  return value.trim();
}

function parseExtraServiceType(value) {
  if (typeof value !== "string" || !EXTRA_SERVICE_TYPES.has(value)) {
    throw new ExtraServiceReadError(
      "INVALID_TYPE",
      "type must be SERVICE or EXTRA_FEE",
    );
  }
  return value;
}

export function parseExtraServicePrice(value) {
  if (
    (typeof value !== "number" && typeof value !== "string")
    || (typeof value === "number" && !Number.isFinite(value))
    || (typeof value === "string" && !/^\d+(?:\.\d+)?$/.test(value))
  ) {
    throw new ExtraServiceReadError(
      "INVALID_BASE_PRICE",
      "basePrice must be a valid nonnegative decimal",
    );
  }

  let price;
  try {
    price = new Prisma.Decimal(value);
  } catch {
    throw new ExtraServiceReadError(
      "INVALID_BASE_PRICE",
      "basePrice must be a valid nonnegative decimal",
    );
  }
  if (
    !price.isFinite()
    || price.isNegative()
    || price.decimalPlaces() > 2
    || price.greaterThan(MAX_EXTRA_SERVICE_PRICE)
  ) {
    throw new ExtraServiceReadError(
      "INVALID_BASE_PRICE",
      "basePrice must fit Decimal(10,2) without rounding",
    );
  }
  return price;
}

export function validateExtraServiceCreate(body) {
  assertOnlyFields(body, CREATE_FIELDS);
  for (const field of CREATE_FIELDS) {
    if (!Object.hasOwn(body, field) || body[field] === null) {
      throw new ExtraServiceReadError("INVALID_BODY", `${field} is required`);
    }
  }
  return {
    name: parseRequiredText(body.name, "name"),
    description: parseRequiredText(body.description, "description"),
    price: parseExtraServicePrice(body.basePrice),
    type: parseExtraServiceType(body.type),
  };
}

export function validateExtraServiceUpdate(body) {
  assertOnlyFields(body, UPDATE_FIELDS);
  const fields = Object.keys(body);
  if (!fields.length) {
    throw new ExtraServiceReadError("INVALID_BODY", "At least one field is required");
  }
  if (fields.some((field) => body[field] === null)) {
    throw new ExtraServiceReadError("INVALID_BODY", "Explicit null values are not allowed");
  }
  return {
    ...(Object.hasOwn(body, "name") ? { name: parseRequiredText(body.name, "name") } : {}),
    ...(Object.hasOwn(body, "description")
      ? { description: parseRequiredText(body.description, "description") }
      : {}),
    ...(Object.hasOwn(body, "basePrice") ? { price: parseExtraServicePrice(body.basePrice) } : {}),
    ...(Object.hasOwn(body, "type") ? { type: parseExtraServiceType(body.type) } : {}),
  };
}
