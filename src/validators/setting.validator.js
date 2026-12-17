import { AppError } from "../utils/app-error.js";

/**
 * Settings are stored per group. Each group is described by a spec:
 *   leaf  -> a validator function (value, path) => normalized value
 *   object -> nested spec
 * DEFAULTS mirror the values shown in the admin mockup (Cài đặt).
 */

const fail = (path, message) => {
  throw new AppError("INVALID_SETTING", `${path} ${message}`, 400);
};

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const time = (value, path) => {
  if (typeof value !== "string" || !TIME_PATTERN.test(value)) fail(path, "must use HH:mm");
  return value;
};
const bool = (value, path) => {
  if (typeof value !== "boolean") fail(path, "must be a boolean");
  return value;
};
const number = ({ min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) => (value, path) => {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(path, "must be a number");
  if (integer && !Number.isInteger(value)) fail(path, "must be an integer");
  if (value < min || value > max) fail(path, `must be between ${min} and ${max}`);
  return value;
};
const percent = number({ min: 0, max: 100 });
const money = number({ min: 0, integer: true });
const integer = (min, max) => number({ min, max, integer: true });
const text = ({ max = 255, optional = false } = {}) => (value, path) => {
  if (optional && (value === null || value === "")) return null;
  if (typeof value !== "string" || !value.trim()) fail(path, "must be a non-empty string");
  if (value.trim().length > max) fail(path, `must be at most ${max} characters`);
  return value.trim();
};
const email = (value, path) => {
  const normalized = text({ max: 254 })(value, path);
  if (!EMAIL_PATTERN.test(normalized)) fail(path, "must be a valid email");
  return normalized.toLowerCase();
};
const oneOf = (values) => (value, path) => {
  if (!values.includes(value)) fail(path, `must be one of ${values.join(", ")}`);
  return value;
};

export const VAT_BASES = Object.freeze(["AMOUNT", "AMOUNT_PLUS_SERVICE"]);
export const PAYMENT_METHODS = Object.freeze(["CASH", "TRANSFER", "CARD", "ONLINE"]);

export const SETTING_SPECS = Object.freeze({
  hotel: {
    name: text({ max: 120 }),
    taxCode: text({ max: 32, optional: true }),
    address: text({ max: 255 }),
    phone: text({ max: 32 }),
    email,
    logoUrl: text({ max: 500, optional: true }),
  },
  bookingPolicy: {
    checkInTime: time,
    checkOutTime: time,
    lateCheckOut: {
      feePercent: percent,
      until: time,
      fullNightAfter: time,
    },
    depositPercent: percent,
    holdWithoutDepositUntil: time,
    autoCancelUnpaidHold: bool,
    freeCancellationHours: integer(0, 720),
    lateCancellationMaxNights: integer(0, 30),
    noShowAt: time,
    refundOutsidePolicyRequiresApproval: bool,
    children: {
      freeUnderAge: integer(0, 18),
      discountedUnderAge: integer(0, 18),
      discountedBreakfastPercent: percent,
    },
    extraBedPrice: money,
    requireIdForBooker: bool,
    requireIdForCompanions: bool,
    requireInspectionBeforeCheckout: bool,
    waiverRequiresApproval: bool,
  },
  taxFee: {
    vatPercent: percent,
    serviceChargePercent: percent,
    vatBase: oneOf(VAT_BASES),
    roundingUnit: integer(1, 1000),
    eInvoice: {
      templateCode: text({ max: 32, optional: true }),
      provider: text({ max: 64, optional: true }),
    },
  },
  payment: {
    methods: Object.fromEntries(PAYMENT_METHODS.map((method) => [method, bool])),
    cashFloat: money,
    allowedCashVariance: money,
  },
  emailTemplates: {
    arrivalReminder: { enabled: bool, daysBefore: integer(1, 7), subject: text({ max: 200 }), body: text({ max: 5000 }) },
    cancellation: { enabled: bool, subject: text({ max: 200 }), body: text({ max: 5000 }) },
    reviewInvite: { enabled: bool, daysAfter: integer(0, 7), subject: text({ max: 200 }), body: text({ max: 5000 }) },
  },
});

export const SETTING_DEFAULTS = Object.freeze({
  hotel: {
    name: "Diamond Sea Hotel",
    taxCode: null,
    address: "128 Võ Nguyên Giáp, Phước Mỹ, Sơn Trà, Đà Nẵng",
    phone: "0236 3 888 999",
    email: "booking@diamondsea.vn",
    logoUrl: null,
  },
  bookingPolicy: {
    checkInTime: "14:00",
    checkOutTime: "12:00",
    lateCheckOut: { feePercent: 50, until: "15:00", fullNightAfter: "18:00" },
    depositPercent: 30,
    holdWithoutDepositUntil: "18:00",
    autoCancelUnpaidHold: true,
    freeCancellationHours: 48,
    lateCancellationMaxNights: 1,
    noShowAt: "23:59",
    refundOutsidePolicyRequiresApproval: true,
    children: { freeUnderAge: 6, discountedUnderAge: 13, discountedBreakfastPercent: 50 },
    extraBedPrice: 400000,
    requireIdForBooker: true,
    requireIdForCompanions: false,
    requireInspectionBeforeCheckout: true,
    waiverRequiresApproval: true,
  },
  taxFee: {
    vatPercent: 8,
    serviceChargePercent: 5,
    vatBase: "AMOUNT_PLUS_SERVICE",
    roundingUnit: 10,
    eInvoice: { templateCode: null, provider: null },
  },
  payment: {
    methods: { CASH: true, TRANSFER: true, CARD: false, ONLINE: false },
    cashFloat: 5000000,
    allowedCashVariance: 0,
  },
  emailTemplates: {
    arrivalReminder: {
      enabled: true,
      daysBefore: 1,
      subject: "Nhắc lịch nhận phòng {{bookingCode}} • {{hotelName}}",
      body: "Kính gửi {{guestName}},\n\n{{hotelName}} xin nhắc Quý khách lịch nhận phòng {{roomType}} vào {{checkIn}} (từ {{checkInTime}}), trả phòng {{checkOut}}.\nMã đặt phòng: {{bookingCode}}.\n\nXem chi tiết: {{bookingLink}}\nMọi yêu cầu xin liên hệ {{hotelPhone}}.\n\nHẹn gặp Quý khách!",
    },
    cancellation: {
      enabled: true,
      subject: "Xác nhận huỷ đặt phòng {{bookingCode}} • {{hotelName}}",
      body: "Kính gửi {{guestName}},\n\nĐặt phòng {{bookingCode}} ({{roomType}}, {{checkIn}} – {{checkOut}}) đã được huỷ.\nLý do: {{cancelReason}}\nKhoản hoàn (nếu có) sẽ được xử lý theo chính sách huỷ của khách sạn.\n\nMọi thắc mắc xin liên hệ {{hotelPhone}}.",
    },
    reviewInvite: {
      enabled: true,
      daysAfter: 1,
      subject: "Chia sẻ cảm nhận về kỳ nghỉ tại {{hotelName}}",
      body: "Kính gửi {{guestName}},\n\nCảm ơn Quý khách đã lưu trú tại {{hotelName}} ({{checkIn}} – {{checkOut}}).\nQuý khách vui lòng dành một phút đánh giá kỳ nghỉ để chúng tôi phục vụ tốt hơn:\n{{reviewLink}}\n\nTrân trọng.",
    },
  },
});

export const SETTING_GROUPS = Object.freeze(Object.keys(SETTING_SPECS));

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function parseSettingGroup(value) {
  if (!SETTING_GROUPS.includes(value)) {
    throw new AppError("SETTING_GROUP_NOT_FOUND", `Unknown settings group: ${value}`, 404);
  }
  return value;
}

/** Deep-merge `patch` over `base`; plain objects merge, everything else replaces. */
export function mergeSettings(base, patch) {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch;
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    result[key] = isPlainObject(value) && isPlainObject(base[key]) ? mergeSettings(base[key], value) : value;
  }
  return result;
}

function validateAgainst(spec, value, path) {
  if (!isPlainObject(value)) fail(path, "must be an object");
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(spec, key)) fail(`${path}.${key}`, "is not a known setting");
  }
  const result = {};
  for (const [key, rule] of Object.entries(spec)) {
    const fieldPath = `${path}.${key}`;
    if (!Object.hasOwn(value, key)) fail(fieldPath, "is required");
    result[key] = typeof rule === "function"
      ? rule(value[key], fieldPath)
      : validateAgainst(rule, value[key], fieldPath);
  }
  return result;
}

/** Validate a complete group value (defaults already merged in). */
export function validateSettingGroup(group, value) {
  const normalized = validateAgainst(SETTING_SPECS[group], value, group);
  if (group === "bookingPolicy"
    && normalized.children.discountedUnderAge < normalized.children.freeUnderAge) {
    fail("bookingPolicy.children.discountedUnderAge", "must not be lower than freeUnderAge");
  }
  return normalized;
}

/** Validate the shape of a PATCH body before merging (rejects unknown keys early). */
export function parseSettingPatch(group, body) {
  if (!isPlainObject(body) || !Object.keys(body).length) {
    throw new AppError("INVALID_SETTING", "Request body must be a non-empty object", 400);
  }
  const check = (spec, value, path) => {
    for (const [key, nested] of Object.entries(value)) {
      if (!Object.hasOwn(spec, key)) fail(`${path}.${key}`, "is not a known setting");
      if (typeof spec[key] !== "function" && isPlainObject(nested)) check(spec[key], nested, `${path}.${key}`);
    }
  };
  check(SETTING_SPECS[group], body, group);
  return body;
}
