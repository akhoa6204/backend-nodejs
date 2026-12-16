import { AppError } from "../utils/app-error.js";

export const GUEST_TAGS = Object.freeze(["VIP", "CORPORATE", "BLACKLIST"]);
export const GUEST_ID_TYPES = Object.freeze(["CCCD", "PASSPORT"]);
export const GUEST_SEGMENTS = Object.freeze(["ALL", "IN_HOUSE", "RETURNING", ...GUEST_TAGS]);

const invalid = (message) => new AppError("INVALID_GUEST", message, 400);
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Digits only, with a leading 84 folded into 0, so "+84 905 123 456" and "0905123456" match. */
export function phoneKeyOf(phone) {
  if (typeof phone !== "string") return null;
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("84") && digits.length >= 11) digits = `0${digits.slice(2)}`;
  return digits.length >= 6 ? digits.slice(0, 20) : null;
}

export const emailKeyOf = (email) => (typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null);

function text(value, field, { max, required = false } = {}) {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    if (required) throw invalid(`${field} is required`);
    return null;
  }
  if (typeof value !== "string") throw invalid(`${field} must be a string`);
  const trimmed = value.trim();
  if (max && trimmed.length > max) throw invalid(`${field} must be at most ${max} characters`);
  return trimmed;
}

function dateOnly(value, field) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid(`${field} must be YYYY-MM-DD`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw invalid(`${field} is not a valid date`);
  if (date > new Date()) throw invalid(`${field} must be in the past`);
  return date;
}

function tags(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw invalid("tags must be an array");
  const unknown = value.filter((tag) => !GUEST_TAGS.includes(tag));
  if (unknown.length) throw invalid(`tags must be among ${GUEST_TAGS.join(", ")}`);
  return [...new Set(value)];
}

const FIELDS = ["fullName", "phone", "email", "idType", "idNumber", "dob", "nationality", "address", "tags", "note"];

const PARSERS = {
  fullName: (v) => text(v, "fullName", { max: 120, required: true }),
  phone: (v) => {
    const phone = text(v, "phone", { max: 30 });
    if (phone && !phoneKeyOf(phone)) throw invalid("phone must have at least 6 digits");
    return phone;
  },
  email: (v) => {
    const email = text(v, "email", { max: 191 });
    if (email && !EMAIL.test(email)) throw invalid("email is not valid");
    return email ? email.toLowerCase() : null;
  },
  idType: (v) => {
    if (v == null || v === "") return null;
    if (!GUEST_ID_TYPES.includes(v)) throw invalid(`idType must be one of ${GUEST_ID_TYPES.join(", ")}`);
    return v;
  },
  idNumber: (v) => text(v, "idNumber", { max: 30 }),
  dob: (v) => dateOnly(v, "dob"),
  nationality: (v) => text(v, "nationality", { max: 60 }),
  address: (v) => text(v, "address", { max: 255 }),
  tags,
  note: (v) => text(v, "note", { max: 2000 }),
};

function parseFields(body, { partial }) {
  if (!isPlainObject(body)) throw invalid("Request body must be an object");
  const unknown = Object.keys(body).filter((key) => !FIELDS.includes(key));
  if (unknown.length) throw invalid(`Unknown field: ${unknown.join(", ")}`);
  const keys = partial ? Object.keys(body) : FIELDS;
  if (partial && keys.length === 0) throw invalid("Send at least one field to update");
  const data = {};
  for (const key of keys) data[key] = PARSERS[key](body[key]);
  return data;
}

/** POST body. A guest needs a name and a phone or an email, so bookings can be matched to them. */
export function parseGuestCreate(body) {
  const data = parseFields(body, { partial: false });
  if (!data.phone && !data.email) throw invalid("phone or email is required");
  return data;
}

export function parseGuestUpdate(body) {
  return parseFields(body, { partial: true });
}

export function parseGuestId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError("INVALID_ID", "Guest id must be a positive integer", 400);
  return id;
}

export function parseGuestListQuery(query = {}) {
  const segment = query.segment == null || query.segment === "" ? "ALL" : String(query.segment);
  if (!GUEST_SEGMENTS.includes(segment)) throw invalid(`segment must be one of ${GUEST_SEGMENTS.join(", ")}`);
  const q = query.q == null ? "" : String(query.q).trim().slice(0, 100);
  return { segment, q };
}

export function parseGuestLookup(query = {}) {
  const phoneKey = phoneKeyOf(query.phone == null ? null : String(query.phone));
  const email = emailKeyOf(query.email == null ? null : String(query.email));
  const excludeId = query.excludeId == null || query.excludeId === "" ? null : parseGuestId(query.excludeId);
  if (!phoneKey && !email) throw invalid("phone or email is required");
  return { phoneKey, email, excludeId };
}
