import { Prisma } from "@prisma/client";
import { getSettingGroup } from "../setting.service.js";
import { SETTING_DEFAULTS } from "../../validators/setting.validator.js";

/**
 * Booking policy rules that depend on the hotel clock (UTC+7, no DST).
 * All dates stored on Booking.checkIn / checkOut are calendar dates at 00:00 UTC.
 */
const HOTEL_OFFSET = "+07:00";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Reads the bookingPolicy settings; falls back to defaults when the client has no Setting model. */
export async function loadBookingPolicy(client) {
  if (!client?.setting?.findUnique) return structuredClone(SETTING_DEFAULTS.bookingPolicy);
  return getSettingGroup("bookingPolicy", client);
}

function dayKey(date) {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) throw new TypeError("Invalid booking date");
  return value.toISOString().slice(0, 10);
}

/** The instant of `time` (HH:mm, hotel clock) on the calendar day of `date`. */
export function hotelInstant(date, time, fallback = "00:00") {
  const clock = TIME_PATTERN.test(time ?? "") ? time : fallback;
  return new Date(`${dayKey(date)}T${clock}:00${HOTEL_OFFSET}`);
}

/** The moment an arrival that has not checked in is treated as a no-show (on the arrival day). */
export function noShowDeadline(checkIn, policy = SETTING_DEFAULTS.bookingPolicy) {
  return hotelInstant(checkIn, policy?.noShowAt, SETTING_DEFAULTS.bookingPolicy.noShowAt);
}

/** A booking held without deposit is kept until this moment (on the day before arrival). */
export function holdWithoutDepositDeadline(checkIn, policy = SETTING_DEFAULTS.bookingPolicy) {
  const dayBefore = new Date(new Date(checkIn).getTime() - DAY_MS);
  return hotelInstant(dayBefore, policy?.holdWithoutDepositUntil, SETTING_DEFAULTS.bookingPolicy.holdWithoutDepositUntil);
}

const money = (value) => new Prisma.Decimal(value ?? 0).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

/**
 * Late check-out charge as a share of one night.
 * - up to the check-out time: nothing;
 * - after it and up to `fullNightAfter`: `lateCheckOut.feePercent`;
 * - after `fullNightAfter`: one full night.
 * Only applies on the planned check-out day; a later day is an extension, not a late check-out.
 */
export function calculateLateCheckOutCharge({ checkOut, now = new Date(), nightlyRate, policy = SETTING_DEFAULTS.bookingPolicy }) {
  const late = policy?.lateCheckOut ?? SETTING_DEFAULTS.bookingPolicy.lateCheckOut;
  const rate = money(nightlyRate);
  const checkOutAt = hotelInstant(checkOut, policy?.checkOutTime, SETTING_DEFAULTS.bookingPolicy.checkOutTime);
  const fullNightAt = hotelInstant(checkOut, late.fullNightAfter, SETTING_DEFAULTS.bookingPolicy.lateCheckOut.fullNightAfter);
  const result = (tier, percent) => ({
    tier,
    percent,
    nightlyRate: rate,
    amount: rate.times(percent).dividedBy(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP),
    checkOutAt,
    feeUntil: hotelInstant(checkOut, late.until, SETTING_DEFAULTS.bookingPolicy.lateCheckOut.until),
    fullNightAt,
  });
  if (dayKey(now.getTime() + 7 * HOUR_MS) !== dayKey(checkOut) || now <= checkOutAt) return result("NONE", 0);
  if (now > fullNightAt) return result("FULL_NIGHT", 100);
  return result("PARTIAL", Number(late.feePercent) || 0);
}

/**
 * Late cancellation or no-show: the hotel keeps what was paid, but at most
 * `lateCancellationMaxNights` nights (with service charge and VAT). The rest is refunded.
 */
export function calculateLateCancellationRetention({ paidAmount, nightlyTotal, policy = SETTING_DEFAULTS.bookingPolicy }) {
  const paid = money(paidAmount);
  const nights = Number.isInteger(Number(policy?.lateCancellationMaxNights))
    ? Number(policy.lateCancellationMaxNights)
    : SETTING_DEFAULTS.bookingPolicy.lateCancellationMaxNights;
  const cap = money(nightlyTotal).times(nights);
  const retained = Prisma.Decimal.min(paid, cap);
  return { maxNights: nights, retained, refund: paid.minus(retained) };
}
