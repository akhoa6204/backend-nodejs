import { prisma } from "../config/prisma.js";
import {
  SETTING_DEFAULTS,
  SETTING_GROUPS,
  mergeSettings,
  parseSettingGroup,
  parseSettingPatch,
  validateSettingGroup,
} from "../validators/setting.validator.js";

const clone = (value) => structuredClone(value);

/** Stored value merged over defaults, so groups gain new keys without a migration. */
function resolveGroup(group, stored) {
  return mergeSettings(clone(SETTING_DEFAULTS[group]), stored ?? {});
}

export async function getAllSettings(client = prisma) {
  const rows = await client.setting.findMany({ where: { key: { in: [...SETTING_GROUPS] } } });
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  return Object.fromEntries(SETTING_GROUPS.map((group) => [group, resolveGroup(group, byKey.get(group))]));
}

export async function getSettingGroup(rawGroup, client = prisma) {
  const group = parseSettingGroup(rawGroup);
  const row = await client.setting.findUnique({ where: { key: group } });
  return resolveGroup(group, row?.value);
}

/** Partially update one group. Returns the full, validated group. */
export async function updateSettingGroup(rawGroup, body, { userId, client = prisma } = {}) {
  const group = parseSettingGroup(rawGroup);
  const patch = parseSettingPatch(group, body);
  const current = await getSettingGroup(group, client);
  const next = validateSettingGroup(group, mergeSettings(current, patch));
  const updatedById = Number.isSafeInteger(Number(userId)) ? Number(userId) : null;
  await client.setting.upsert({
    where: { key: group },
    create: { key: group, value: next, updatedById },
    update: { value: next, updatedById },
  });
  return next;
}

/** Subset safe to show on the public website and in guest emails. */
export async function getPublicSettings(client = prisma) {
  const { hotel, bookingPolicy } = await getAllSettings(client);
  return {
    hotel,
    bookingPolicy: {
      checkInTime: bookingPolicy.checkInTime,
      checkOutTime: bookingPolicy.checkOutTime,
      depositPercent: bookingPolicy.depositPercent,
      freeCancellationHours: bookingPolicy.freeCancellationHours,
      lateCancellationMaxNights: bookingPolicy.lateCancellationMaxNights,
      holdWithoutDepositUntil: bookingPolicy.holdWithoutDepositUntil,
      noShowAt: bookingPolicy.noShowAt,
      lateCheckOut: bookingPolicy.lateCheckOut,
      children: bookingPolicy.children,
      extraBedPrice: bookingPolicy.extraBedPrice,
    },
  };
}

const roundTo = (value, unit) => Math.round(value / unit) * unit;

/**
 * Service charge + VAT for a chargeable amount, using the taxFee settings.
 * Example (defaults): 1.000.000 -> service 50.000, VAT 84.000, total 1.134.000.
 */
export function calculateTaxAndFees(amount, taxFee = SETTING_DEFAULTS.taxFee) {
  const base = Number(amount) || 0;
  const unit = taxFee.roundingUnit || 1;
  const serviceCharge = roundTo((base * taxFee.serviceChargePercent) / 100, unit);
  const vatBase = taxFee.vatBase === "AMOUNT_PLUS_SERVICE" ? base + serviceCharge : base;
  const vat = roundTo((vatBase * taxFee.vatPercent) / 100, unit);
  return { amount: base, serviceCharge, vat, total: base + serviceCharge + vat };
}
