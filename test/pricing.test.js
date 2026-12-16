import assert from "node:assert/strict";
import test from "node:test";
import { permissionsForRole } from "../src/constants/permissions.js";
import { pricingRouter } from "../src/routes/pricing.routes.js";
import {
  bulkUpdateRates,
  getPricingCalendar,
  nightlyPrice,
  quoteStay,
  roundRulePrice,
  saveRates,
  updatePricingRule,
} from "../src/services/pricing.service.js";
import { parseRuleCreate } from "../src/validators/pricing.validator.js";

const d = (iso) => new Date(`${iso}T00:00:00.000Z`);
const rule = (id, type, adjustmentPercent, conditions, extra = {}) => ({
  id, name: `${type} ${id}`, type, adjustmentPercent, conditions, channels: ["WEBSITE", "FRONT_DESK", "OTA"], isActive: true, ...extra,
});
const WEEKEND = rule(1, "WEEKEND", 15, { weekdays: [5, 6] });
const XMAS = rule(2, "SEASON", 30, { from: "2026-12-24", to: "2026-12-25" });
const LONG = rule(3, "LONG_STAY", -10, { minNights: 3 });
const EARLY = rule(4, "EARLY_BIRD", -8, { daysBefore: 30 });
const LAST = rule(5, "LAST_MINUTE", -12, { withinHours: 48, occupancyBelow: 50 });

function fakeClient({ rules = [], overrides = [], rooms = 10, bookings = [], roomTypes = [] } = {}) {
  const calls = [];
  const client = {
    calls,
    pricingRule: {
      findMany: async () => rules,
      findUnique: async ({ where }) => rules.find((r) => r.id === where.id) ?? null,
      update: async ({ where, data }) => { calls.push(["rule.update", data]); return { ...rules.find((r) => r.id === where.id), ...data }; },
    },
    roomRate: {
      findMany: async ({ where }) => overrides.filter((o) => (!where.roomTypeId || o.roomTypeId === where.roomTypeId) && o.date >= where.date.gte && o.date < where.date.lt),
      upsert: async (args) => { calls.push(["rate.upsert", args]); return args.create; },
      deleteMany: async (args) => { calls.push(["rate.delete", args]); return { count: 1 }; },
    },
    room: { count: async () => rooms },
    booking: { findMany: async () => bookings },
    roomType: { findMany: async ({ where }) => roomTypes.filter((t) => !where?.id?.in || where.id.in.includes(t.id)) },
    $transaction: async (fn) => fn(client),
  };
  return client;
}

test("rule prices round to 10.000 ₫, half down, like the rate sheet", () => {
  assert.equal(roundRulePrice(850_000 * 1.15), 980_000);
  assert.equal(roundRulePrice(5_700_000 * 1.15), 6_550_000);
  assert.equal(roundRulePrice(2_250_000 * 1.15), 2_590_000);
  assert.equal(roundRulePrice(1_420_000 * 1.3), 1_850_000);
});

test("a season beats a weekend, and a hand-set price beats both", () => {
  const rules = [WEEKEND, XMAS];
  assert.deepEqual(nightlyPrice({ basePrice: 850_000, date: d("2026-12-21"), rules }), { price: 850_000, source: "BASE", rule: null });
  assert.equal(nightlyPrice({ basePrice: 850_000, date: d("2026-12-18"), rules }).price, 980_000); // Friday
  const christmasFriday = nightlyPrice({ basePrice: 850_000, date: d("2026-12-25"), rules });
  assert.equal(christmasFriday.price, 1_100_000);
  assert.equal(christmasFriday.rule.type, "SEASON");
  assert.equal(nightlyPrice({ basePrice: 850_000, date: d("2026-12-25"), rules, override: 1_500_000 }).source, "OVERRIDE");
  const websiteOnly = rule(9, "WEEKEND", 15, { weekdays: [5] }, { channels: ["WEBSITE"] });
  assert.equal(nightlyPrice({ basePrice: 100_000, date: d("2026-12-18"), rules: [websiteOnly], channel: "FRONT_DESK" }).source, "BASE");
});

test("a stay adds up its nights and applies stay rules, capped at 25% off", async () => {
  const roomType = { id: 1, basePrice: 850_000 };
  const client = fakeClient({ rules: [WEEKEND, LONG, EARLY, LAST], overrides: [{ roomTypeId: 1, date: d("2027-01-04"), price: 900_000 }] });
  // Thu 31/12 -> Mon 4/1 + Tue: 850 + 980 (Fri) + 980 (Sat) + 850 (Sun) + 900 (hand-set Mon)
  const quote = await quoteStay(client, { roomType, checkIn: d("2026-12-31"), checkOut: d("2027-01-05"), bookedAt: d("2026-11-01") });
  assert.equal(quote.nightlyTotal, 4_560_000);
  assert.deepEqual(quote.stayRules.map((r) => r.type), ["LONG_STAY", "EARLY_BIRD"]);
  assert.equal(quote.stayAdjustmentPercent, -18);
  assert.equal(quote.subtotal, 3_739_200);
  assert.equal(quote.unitPrice * 5, quote.subtotal);

  const lastMinute = await quoteStay(fakeClient({ rules: [LONG, LAST, rule(6, "LONG_STAY", -10, { minNights: 2 })], rooms: 10 }), {
    roomType, checkIn: d("2026-12-15"), checkOut: d("2026-12-19"), bookedAt: new Date("2026-12-14T10:00:00Z"),
  });
  assert.equal(lastMinute.stayAdjustmentPercent, -25);
});

test("stays fall back to the base price when the client has no pricing tables", async () => {
  const quote = await quoteStay({}, { roomType: { id: 1, basePrice: 500_000 }, checkIn: d("2026-12-18"), checkOut: d("2026-12-20") });
  assert.equal(quote.subtotal, 1_000_000);
  assert.equal(quote.unitPrice, 500_000);
});

test("calendar shows each type's nightly prices, occupancy and holidays", async () => {
  const client = fakeClient({
    rules: [WEEKEND, XMAS],
    roomTypes: [{ id: 1, name: "Standard", basePrice: 850_000 }],
    rooms: 4,
    bookings: [{ checkIn: d("2026-12-24"), checkOut: d("2026-12-26") }, { checkIn: d("2026-12-25"), checkOut: d("2026-12-26") }],
  });
  const calendar = await getPricingCalendar({ from: "2026-12-24", days: "3" }, { client });
  assert.deepEqual(calendar.days.map((day) => [day.date, day.holiday, day.occupancy]), [["2026-12-24", true, 25], ["2026-12-25", true, 50], ["2026-12-26", false, 0]]);
  assert.deepEqual(calendar.roomTypes[0].rates.map((r) => r.price), [1_100_000, 1_100_000, 980_000]);
  await assert.rejects(getPricingCalendar({ from: "2026-12-24", days: "90" }, { client }), /days/);
});

test("saving rates upserts prices and clears nulls", async () => {
  const client = fakeClient({ roomTypes: [{ id: 2, name: "Deluxe", basePrice: 1_420_000 }] });
  const result = await saveRates({ changes: [{ roomTypeId: 2, date: "2026-12-24", price: 1_850_000 }, { roomTypeId: 2, date: "2026-12-25", price: null }] }, { client, userId: 7 });
  assert.deepEqual(result, { saved: 1, cleared: 1 });
  assert.equal(client.calls[0][1].create.updatedById, 7);
  await assert.rejects(saveRates({ changes: [{ roomTypeId: 9, date: "2026-12-24", price: 1 }] }, { client }), (e) => e.status === 404);
});

test("bulk change works from the base price and can preview", async () => {
  const client = fakeClient({ roomTypes: [{ id: 2, name: "Deluxe Ocean View", basePrice: 1_420_000 }, { id: 3, name: "Family Suite", basePrice: 2_250_000 }] });
  const body = { roomTypeIds: [2, 3], from: "2026-12-24", to: "2027-01-01", mode: "PERCENT", value: 25, preview: true };
  const preview = await bulkUpdateRates(body, { client });
  assert.equal(preview.changed, 18);
  assert.deepEqual(preview.samples.map((s) => s.newPrice), [1_775_000, 2_812_500]);
  assert.equal(client.calls.length, 0);
  const weekendsOnly = await bulkUpdateRates({ ...body, preview: false, weekdays: [5, 6], mode: "AMOUNT", value: 100_000 }, { client });
  assert.equal(weekendsOnly.changed, 6);
  assert.equal(client.calls.filter(([name]) => name === "rate.upsert").length, 6);
  await assert.rejects(bulkUpdateRates({ ...body, mode: "AMOUNT", value: -5_000_000 }, { client }), /not be positive/);
});

test("rule validation follows the type", () => {
  assert.deepEqual(parseRuleCreate({ name: "Cuối tuần", type: "WEEKEND", adjustmentPercent: 15, conditions: { weekdays: [6, 5, 5] } }).conditions, { weekdays: [5, 6] });
  assert.throws(() => parseRuleCreate({ name: "x", type: "SEASON", adjustmentPercent: 10, conditions: { from: "2026-12-25", to: "2026-12-24" } }), /before/);
  assert.throws(() => parseRuleCreate({ name: "x", type: "EARLY_BIRD", adjustmentPercent: 0, conditions: { daysBefore: 30 } }), /adjustmentPercent/);
  assert.throws(() => parseRuleCreate({ name: "x", type: "LONG_STAY", adjustmentPercent: -5, conditions: { minNights: 3 }, channels: ["FAX"] }), /channels/);
});

test("rule updates keep the type and check conditions against it", async () => {
  const client = fakeClient({ rules: [LONG] });
  await assert.rejects(updatePricingRule("3", { conditions: { weekdays: [1] } }, { client }), /Unknown field/);
  const updated = await updatePricingRule("3", { isActive: false }, { client });
  assert.equal(updated.isActive, false);
});

test("pricing routes and permissions", () => {
  const routes = pricingRouter.stack.map((layer) => `${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path}`);
  assert.deepEqual(routes, ["GET /calendar", "PUT /rates", "POST /rates/bulk", "GET /rules", "POST /rules", "PATCH /rules/:id", "DELETE /rules/:id"]);
  assert.ok(permissionsForRole("RECEPTIONIST").includes("PRICING_READ"));
  assert.ok(!permissionsForRole("RECEPTIONIST").includes("PRICING_UPDATE"));
  assert.ok(permissionsForRole("MANAGER").includes("PRICING_UPDATE"));
});
