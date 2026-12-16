import { AppError } from "../utils/app-error.js";

export const PRICING_RULE_TYPES = Object.freeze(["WEEKEND", "SEASON", "LONG_STAY", "EARLY_BIRD", "LAST_MINUTE"]);
/** Rules that change the price of a night; the others change the whole stay. */
export const NIGHTLY_RULE_TYPES = Object.freeze(["WEEKEND", "SEASON"]);
export const PRICING_CHANNELS = Object.freeze(["WEBSITE", "FRONT_DESK", "OTA"]);
export const BULK_MODES = Object.freeze(["FIXED", "PERCENT", "AMOUNT"]);
export const MAX_CALENDAR_DAYS = 62;
export const MAX_BULK_DAYS = 366;

const invalid = (message) => new AppError("INVALID_PRICING", message, 400);
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function parseDateOnly(value, field) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid(`${field} must be YYYY-MM-DD`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw invalid(`${field} is not a valid date`);
  return date;
}

const intIn = (value, field, min, max) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw invalid(`${field} must be an integer from ${min} to ${max}`);
  return number;
};

function rejectUnknown(body, allowed) {
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length) throw invalid(`Unknown field: ${unknown.join(", ")}`);
}

/** Conditions per type: WEEKEND {weekdays 0-6}, SEASON {from, to}, LONG_STAY {minNights}, EARLY_BIRD {daysBefore}, LAST_MINUTE {withinHours, occupancyBelow}. */
export function parseConditions(type, value) {
  if (!isPlainObject(value)) throw invalid("conditions must be an object");
  switch (type) {
    case "WEEKEND": {
      rejectUnknown(value, ["weekdays"]);
      if (!Array.isArray(value.weekdays) || value.weekdays.length === 0) throw invalid("conditions.weekdays must list at least one day (0 = Sunday)");
      return { weekdays: [...new Set(value.weekdays.map((day) => intIn(day, "conditions.weekdays", 0, 6)))].sort() };
    }
    case "SEASON": {
      rejectUnknown(value, ["from", "to"]);
      const from = parseDateOnly(value.from, "conditions.from");
      const to = parseDateOnly(value.to, "conditions.to");
      if (to < from) throw invalid("conditions.to must not be before conditions.from");
      return { from: value.from, to: value.to };
    }
    case "LONG_STAY":
      rejectUnknown(value, ["minNights"]);
      return { minNights: intIn(value.minNights, "conditions.minNights", 2, 90) };
    case "EARLY_BIRD":
      rejectUnknown(value, ["daysBefore"]);
      return { daysBefore: intIn(value.daysBefore, "conditions.daysBefore", 1, 365) };
    case "LAST_MINUTE":
      rejectUnknown(value, ["withinHours", "occupancyBelow"]);
      return {
        withinHours: intIn(value.withinHours, "conditions.withinHours", 1, 168),
        occupancyBelow: intIn(value.occupancyBelow, "conditions.occupancyBelow", 1, 100),
      };
    default:
      throw invalid(`type must be one of ${PRICING_RULE_TYPES.join(", ")}`);
  }
}

function parseAdjustment(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0 || number < -90 || number > 300) throw invalid("adjustmentPercent must be between -90 and 300 and not 0");
  return Math.round(number * 100) / 100;
}

function parseChannels(value) {
  if (value === undefined) return [...PRICING_CHANNELS];
  if (!Array.isArray(value) || value.length === 0) throw invalid("channels must list at least one channel");
  const unknown = value.filter((channel) => !PRICING_CHANNELS.includes(channel));
  if (unknown.length) throw invalid(`channels must be among ${PRICING_CHANNELS.join(", ")}`);
  return [...new Set(value)];
}

function parseName(value) {
  if (typeof value !== "string" || !value.trim()) throw invalid("name is required");
  if (value.trim().length > 80) throw invalid("name must be at most 80 characters");
  return value.trim();
}

const RULE_FIELDS = ["name", "type", "adjustmentPercent", "conditions", "channels", "isActive"];

export function parseRuleCreate(body) {
  if (!isPlainObject(body)) throw invalid("Request body must be an object");
  rejectUnknown(body, RULE_FIELDS);
  if (!PRICING_RULE_TYPES.includes(body.type)) throw invalid(`type must be one of ${PRICING_RULE_TYPES.join(", ")}`);
  if (body.isActive !== undefined && typeof body.isActive !== "boolean") throw invalid("isActive must be a boolean");
  return {
    name: parseName(body.name),
    type: body.type,
    adjustmentPercent: parseAdjustment(body.adjustmentPercent),
    conditions: parseConditions(body.type, body.conditions),
    channels: parseChannels(body.channels),
    isActive: body.isActive ?? true,
  };
}

/** PATCH: the type is fixed once created; conditions are checked against it. */
export function parseRuleUpdate(body, type) {
  if (!isPlainObject(body) || Object.keys(body).length === 0) throw invalid("Send at least one field to update");
  rejectUnknown(body, RULE_FIELDS.filter((field) => field !== "type"));
  const patch = {};
  if ("name" in body) patch.name = parseName(body.name);
  if ("adjustmentPercent" in body) patch.adjustmentPercent = parseAdjustment(body.adjustmentPercent);
  if ("conditions" in body) patch.conditions = parseConditions(type, body.conditions);
  if ("channels" in body) patch.channels = parseChannels(body.channels);
  if ("isActive" in body) {
    if (typeof body.isActive !== "boolean") throw invalid("isActive must be a boolean");
    patch.isActive = body.isActive;
  }
  return patch;
}

export function parseId(value, field = "id") {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("INVALID_ID", `${field} must be a positive integer`, 400);
  return id;
}

export function parseCalendarQuery(query = {}, now = new Date()) {
  const from = query.from ? parseDateOnly(String(query.from), "from") : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const days = query.days == null || query.days === "" ? 14 : intIn(query.days, "days", 1, MAX_CALENDAR_DAYS);
  return { from, days };
}

function parsePrice(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > 99_999_999) throw invalid(`${field} must be a positive amount`);
  return Math.round(number);
}

/** PUT /rates: [{ roomTypeId, date, price }]; price null removes the hand-set price. */
export function parseRateChanges(body) {
  if (!isPlainObject(body)) throw invalid("Request body must be an object");
  rejectUnknown(body, ["changes"]);
  if (!Array.isArray(body.changes) || body.changes.length === 0) throw invalid("changes must be a non-empty array");
  if (body.changes.length > 2000) throw invalid("Send at most 2000 changes at once");
  return body.changes.map((change, index) => {
    if (!isPlainObject(change)) throw invalid(`changes[${index}] must be an object`);
    rejectUnknown(change, ["roomTypeId", "date", "price"]);
    return {
      roomTypeId: parseId(change.roomTypeId, `changes[${index}].roomTypeId`),
      date: parseDateOnly(change.date, `changes[${index}].date`),
      price: change.price === null ? null : parsePrice(change.price, `changes[${index}].price`),
    };
  });
}

/** POST /rates/bulk: change many nights at once, relative to the base price. */
export function parseBulkRates(body) {
  if (!isPlainObject(body)) throw invalid("Request body must be an object");
  rejectUnknown(body, ["roomTypeIds", "from", "to", "weekdays", "mode", "value", "preview"]);
  if (!Array.isArray(body.roomTypeIds) || body.roomTypeIds.length === 0) throw invalid("roomTypeIds must list at least one room type");
  const from = parseDateOnly(body.from, "from");
  const to = parseDateOnly(body.to, "to");
  if (to < from) throw invalid("to must not be before from");
  if ((to - from) / 86_400_000 + 1 > MAX_BULK_DAYS) throw invalid(`The range must be at most ${MAX_BULK_DAYS} days`);
  const weekdays = body.weekdays === undefined ? [0, 1, 2, 3, 4, 5, 6] : body.weekdays;
  if (!Array.isArray(weekdays) || weekdays.length === 0) throw invalid("weekdays must list at least one day");
  if (!BULK_MODES.includes(body.mode)) throw invalid(`mode must be one of ${BULK_MODES.join(", ")}`);
  const value = Number(body.value);
  if (!Number.isFinite(value) || (body.mode === "FIXED" && value <= 0) || (body.mode === "PERCENT" && (value <= -90 || value > 300))) {
    throw invalid("value is out of range for this mode");
  }
  return {
    roomTypeIds: [...new Set(body.roomTypeIds.map((id) => parseId(id, "roomTypeIds")))],
    from,
    to,
    weekdays: [...new Set(weekdays.map((day) => intIn(day, "weekdays", 0, 6)))],
    mode: body.mode,
    value,
    preview: body.preview === true,
  };
}
