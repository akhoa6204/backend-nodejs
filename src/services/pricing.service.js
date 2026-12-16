import { prisma } from "../config/prisma.js";
import { BLOCKING_BOOKING_STATUSES } from "../constants/booking.constants.js";
import { AppError } from "../utils/app-error.js";
import {
  NIGHTLY_RULE_TYPES,
  parseBulkRates,
  parseCalendarQuery,
  parseId,
  parseRateChanges,
  parseRuleCreate,
  parseRuleUpdate,
} from "../validators/pricing.validator.js";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** Stay rules together never take more than this off the room price. */
export const MAX_STAY_DISCOUNT_PERCENT = 25;

const dateKey = (date) => date.toISOString().slice(0, 10);
const utcDay = (date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
const addDays = (date, days) => new Date(date.getTime() + days * DAY_MS);
const money = (value) => Number(value ?? 0);

/** Rule-made prices are rounded to 10.000 ₫ (half down), like the rate sheet. */
export const roundRulePrice = (value) => Math.ceil(value / 10_000 - 0.5) * 10_000;

const ruleApplies = (rule, channel) => rule.isActive !== false && (!channel || (Array.isArray(rule.channels) ? rule.channels : []).includes(channel));

/** The date rule for one night: a season beats a weekend; within a type the biggest change wins. */
export function nightlyRuleFor(date, rules, channel = null) {
  const weekday = date.getUTCDay();
  const key = dateKey(date);
  const pick = (type, test) => rules
    .filter((rule) => rule.type === type && ruleApplies(rule, channel) && test(rule.conditions ?? {}))
    .sort((a, b) => Math.abs(money(b.adjustmentPercent)) - Math.abs(money(a.adjustmentPercent)))[0] ?? null;
  return pick("SEASON", (c) => c.from <= key && key <= c.to)
    ?? pick("WEEKEND", (c) => Array.isArray(c.weekdays) && c.weekdays.includes(weekday));
}

/** Price of one night: a hand-set rate, else the base price changed by the night's rule. */
export function nightlyPrice({ basePrice, date, override = null, rules = [], channel = null }) {
  if (override != null) return { price: money(override), source: "OVERRIDE", rule: null };
  const rule = nightlyRuleFor(date, rules, channel);
  if (!rule) return { price: money(basePrice), source: "BASE", rule: null };
  return {
    price: roundRulePrice(money(basePrice) * (1 + money(rule.adjustmentPercent) / 100)),
    source: "RULE",
    rule: { id: rule.id, name: rule.name, type: rule.type, adjustmentPercent: money(rule.adjustmentPercent) },
  };
}

/** Rooms booked / sellable rooms for each night, in percent. */
export async function occupancyByDay(client, from, days) {
  const to = addDays(from, days);
  const [rooms, bookings] = await Promise.all([
    client.room.count({ where: { isActive: true } }),
    client.booking.findMany({
      where: { status: { in: [...BLOCKING_BOOKING_STATUSES] }, checkIn: { lt: to }, checkOut: { gt: from } },
      select: { checkIn: true, checkOut: true },
    }),
  ]);
  const result = {};
  for (let i = 0; i < days; i += 1) {
    const night = addDays(from, i);
    const booked = bookings.filter((b) => b.checkIn <= night && b.checkOut > night).length;
    result[dateKey(night)] = rooms ? Math.min(100, Math.round((booked / rooms) * 100)) : 0;
  }
  return result;
}

/** Whether the client has the pricing tables (simple test doubles may not). */
const hasPricingTables = (client) => Boolean(client?.roomRate?.findMany && client?.pricingRule?.findMany);

async function activeRules(client) {
  return client.pricingRule.findMany({ where: { isActive: true }, orderBy: { id: "asc" } });
}

/**
 * Price of a stay for one room type: nightly prices (hand-set rates or base
 * price with weekend/season rules), then stay rules (long stay, early bird,
 * last minute) on the total. Returns an even per-night unit price so the
 * invoice ROOM line (unit x nights) matches the subtotal.
 */
export async function quoteStay(client, { roomType, checkIn, checkOut, channel = "WEBSITE", bookedAt = new Date(), withStayRules = true }) {
  const start = utcDay(checkIn);
  const nightsCount = Math.max(1, Math.round((utcDay(checkOut) - start) / DAY_MS));
  const basePrice = money(roomType.basePrice);
  if (!hasPricingTables(client)) {
    return { nights: [], nightlyTotal: basePrice * nightsCount, stayRules: [], stayAdjustmentPercent: 0, unitPrice: basePrice, subtotal: basePrice * nightsCount };
  }
  const end = addDays(start, nightsCount);
  const [overrides, rules] = await Promise.all([
    client.roomRate.findMany({ where: { roomTypeId: roomType.id, date: { gte: start, lt: end } }, select: { date: true, price: true } }),
    activeRules(client),
  ]);
  const overrideByDay = new Map(overrides.map((row) => [dateKey(row.date), row.price]));
  const nights = [];
  for (let i = 0; i < nightsCount; i += 1) {
    const date = addDays(start, i);
    nights.push({ date: dateKey(date), ...nightlyPrice({ basePrice, date, override: overrideByDay.get(dateKey(date)) ?? null, rules, channel }) });
  }
  const nightlyTotal = nights.reduce((sum, night) => sum + night.price, 0);

  const leadMs = start - bookedAt;
  const stayCandidates = withStayRules ? rules.filter((rule) => !NIGHTLY_RULE_TYPES.includes(rule.type) && ruleApplies(rule, channel)) : [];
  let occupancy = null;
  const stayRules = [];
  for (const rule of stayCandidates) {
    const c = rule.conditions ?? {};
    let applies = false;
    if (rule.type === "LONG_STAY") applies = nightsCount >= c.minNights;
    if (rule.type === "EARLY_BIRD") applies = leadMs >= c.daysBefore * DAY_MS;
    if (rule.type === "LAST_MINUTE" && leadMs <= c.withinHours * HOUR_MS) {
      occupancy ??= (await occupancyByDay(client, start, 1))[dateKey(start)];
      applies = occupancy < c.occupancyBelow;
    }
    if (applies) stayRules.push({ id: rule.id, name: rule.name, type: rule.type, adjustmentPercent: money(rule.adjustmentPercent) });
  }
  const stayAdjustmentPercent = Math.max(-MAX_STAY_DISCOUNT_PERCENT, stayRules.reduce((sum, rule) => sum + rule.adjustmentPercent, 0));
  const adjusted = nightlyTotal * (1 + stayAdjustmentPercent / 100);
  const unitPrice = Math.round((adjusted / nightsCount) * 100) / 100;
  return { nights, nightlyTotal, stayRules, stayAdjustmentPercent, unitPrice, subtotal: Math.round(unitPrice * nightsCount * 100) / 100 };
}

/** Rate sheet: price per room type per night, with occupancy and holiday marks. */
export async function getPricingCalendar(query = {}, { client = prisma, now = new Date() } = {}) {
  const { from, days } = parseCalendarQuery(query, now);
  const to = addDays(from, days);
  const [roomTypes, overrides, rules, occupancy] = await Promise.all([
    client.roomType.findMany({ where: { isActive: true }, select: { id: true, name: true, basePrice: true }, orderBy: [{ basePrice: "asc" }, { id: "asc" }] }),
    client.roomRate.findMany({ where: { date: { gte: from, lt: to } }, select: { roomTypeId: true, date: true, price: true } }),
    activeRules(client),
    occupancyByDay(client, from, days),
  ]);
  const overrideMap = new Map(overrides.map((row) => [`${row.roomTypeId}:${dateKey(row.date)}`, row.price]));
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  return {
    from: dateKey(from),
    to: dateKey(addDays(to, -1)),
    days: dates.map((date) => {
      const rule = nightlyRuleFor(date, rules);
      return { date: dateKey(date), weekday: date.getUTCDay(), holiday: rule?.type === "SEASON" && money(rule.adjustmentPercent) > 0, occupancy: occupancy[dateKey(date)] };
    }),
    roomTypes: roomTypes.map((roomType) => ({
      id: roomType.id,
      name: roomType.name,
      basePrice: money(roomType.basePrice),
      rates: dates.map((date) => ({
        date: dateKey(date),
        ...nightlyPrice({ basePrice: roomType.basePrice, date, override: overrideMap.get(`${roomType.id}:${dateKey(date)}`) ?? null, rules }),
      })),
    })),
  };
}

/** Saves hand-set nightly prices from the rate sheet; a null price goes back to automatic. */
export async function saveRates(body, { client = prisma, userId = null } = {}) {
  const changes = parseRateChanges(body);
  const typeIds = [...new Set(changes.map((change) => change.roomTypeId))];
  const found = await client.roomType.findMany({ where: { id: { in: typeIds } }, select: { id: true } });
  const missing = typeIds.filter((id) => !found.some((row) => row.id === id));
  if (missing.length) throw new AppError("ROOM_TYPE_NOT_FOUND", `Room type not found: ${missing.join(", ")}`, 404);
  await client.$transaction(async (tx) => {
    for (const change of changes) {
      const where = { roomTypeId_date: { roomTypeId: change.roomTypeId, date: change.date } };
      if (change.price === null) await tx.roomRate.deleteMany({ where: { roomTypeId: change.roomTypeId, date: change.date } });
      else await tx.roomRate.upsert({ where, create: { roomTypeId: change.roomTypeId, date: change.date, price: change.price, updatedById: userId }, update: { price: change.price, updatedById: userId } });
    }
  });
  return { saved: changes.filter((c) => c.price !== null).length, cleared: changes.filter((c) => c.price === null).length };
}

const bulkPrice = (basePrice, mode, value) => {
  if (mode === "FIXED") return Math.round(value);
  if (mode === "PERCENT") return Math.round(basePrice * (1 + value / 100));
  return Math.round(basePrice + value);
};

/** Sets many nights at once relative to the base price. preview: true only counts. */
export async function bulkUpdateRates(body, { client = prisma, userId = null } = {}) {
  const input = parseBulkRates(body);
  const roomTypes = await client.roomType.findMany({ where: { id: { in: input.roomTypeIds } }, select: { id: true, name: true, basePrice: true } });
  if (roomTypes.length !== input.roomTypeIds.length) throw new AppError("ROOM_TYPE_NOT_FOUND", "Room type not found", 404);
  const dates = [];
  for (let date = input.from; date <= input.to; date = addDays(date, 1)) if (input.weekdays.includes(date.getUTCDay())) dates.push(date);
  const samples = roomTypes.map((roomType) => {
    const price = bulkPrice(money(roomType.basePrice), input.mode, input.value);
    if (price <= 0) throw new AppError("INVALID_PRICING", `The new price for ${roomType.name} would not be positive`, 400);
    return { roomTypeId: roomType.id, name: roomType.name, basePrice: money(roomType.basePrice), newPrice: price };
  });
  const cells = samples.flatMap((sample) => dates.map((date) => ({ roomTypeId: sample.roomTypeId, date, price: sample.newPrice })));
  if (!input.preview && cells.length) {
    await client.$transaction(async (tx) => {
      for (const cell of cells) {
        await tx.roomRate.upsert({
          where: { roomTypeId_date: { roomTypeId: cell.roomTypeId, date: cell.date } },
          create: { ...cell, updatedById: userId },
          update: { price: cell.price, updatedById: userId },
        });
      }
    });
  }
  return { preview: input.preview, changed: cells.length, nights: dates.length, samples };
}

const presentRule = (rule) => ({
  id: rule.id,
  name: rule.name,
  type: rule.type,
  adjustmentPercent: money(rule.adjustmentPercent),
  conditions: rule.conditions,
  channels: rule.channels,
  isActive: rule.isActive,
  createdAt: rule.createdAt,
  updatedAt: rule.updatedAt,
});

export async function listPricingRules({ client = prisma } = {}) {
  const rules = await client.pricingRule.findMany({ orderBy: [{ isActive: "desc" }, { id: "asc" }] });
  return rules.map(presentRule);
}

export async function createPricingRule(body, { client = prisma } = {}) {
  return presentRule(await client.pricingRule.create({ data: parseRuleCreate(body) }));
}

export async function updatePricingRule(idValue, body, { client = prisma } = {}) {
  const id = parseId(idValue);
  const current = await client.pricingRule.findUnique({ where: { id } });
  if (!current) throw new AppError("PRICING_RULE_NOT_FOUND", "Pricing rule not found", 404);
  return presentRule(await client.pricingRule.update({ where: { id }, data: parseRuleUpdate(body, current.type) }));
}

export async function deletePricingRule(idValue, { client = prisma } = {}) {
  const id = parseId(idValue);
  const current = await client.pricingRule.findUnique({ where: { id } });
  if (!current) throw new AppError("PRICING_RULE_NOT_FOUND", "Pricing rule not found", 404);
  await client.pricingRule.delete({ where: { id } });
  return { id };
}
