import test from "node:test";
import assert from "node:assert/strict";
import { calculatePromotionDiscount, promotionAppliesToStay } from "../src/services/promotion.service.js";
import { promotionStatus } from "../src/presenters/promotion.presenter.js";
import { validatePromotion } from "../src/validators/promotion.validator.js";

const stay = { roomTypeId: 2, nights: 4, checkIn: "2027-01-20", bookedAt: "2027-01-01T03:00:00Z" };

test("FREE_NIGHTS discounts the average nightly price for N nights when the stay is longer", () => {
  const promotion = { discountType: "FREE_NIGHTS", discountValue: 1 };
  assert.equal(calculatePromotionDiscount(promotion, 4_000_000, { stay }), 1_000_000);
  assert.equal(calculatePromotionDiscount(promotion, 1_000_000, { stay: { ...stay, nights: 1 } }), 0);
});

test("FIXED_PRICE brings each night down to the fixed price and never raises it", () => {
  const promotion = { discountType: "FIXED_PRICE", discountValue: 800_000 };
  assert.equal(calculatePromotionDiscount(promotion, 4_000_000, { stay }), 800_000);
  assert.equal(calculatePromotionDiscount(promotion, 2_000_000, { stay }), 0);
});

test("FREE_SERVICE gives no money discount", () => {
  assert.equal(calculatePromotionDiscount({ discountType: "FREE_SERVICE", discountValue: 2, giftServiceId: 5 }, 4_000_000, { stay }), 0);
});

test("stay conditions: room type, minimum nights and advance days", () => {
  assert.equal(promotionAppliesToStay({ roomTypeIds: [1, 2] }, stay), true);
  assert.equal(promotionAppliesToStay({ roomTypeIds: [3] }, stay), false);
  assert.equal(promotionAppliesToStay({ minNights: 5 }, stay), false);
  assert.equal(promotionAppliesToStay({ minAdvanceDays: 14 }, stay), true);
  assert.equal(promotionAppliesToStay({ minAdvanceDays: 30 }, stay), false);
  assert.equal(promotionAppliesToStay({ maxAdvanceDays: 7 }, stay), false);
  assert.equal(promotionAppliesToStay({ roomTypeIds: [3] }, null), true);
});

test("display status follows active flag, dates and quota", () => {
  const now = new Date("2027-01-10T00:00:00Z");
  const base = { active: true, startDate: "2027-01-01", endDate: "2027-01-31", quotaTotal: 10, quotaUsed: 0 };
  assert.equal(promotionStatus(base, now), "ACTIVE");
  assert.equal(promotionStatus({ ...base, active: false }, now), "DISABLED");
  assert.equal(promotionStatus({ ...base, startDate: "2027-01-15" }, now), "UPCOMING");
  assert.equal(promotionStatus({ ...base, endDate: "2027-01-05" }, now), "EXPIRED");
  assert.equal(promotionStatus({ ...base, quotaUsed: 10 }, now), "SOLD_OUT");
});

test("validator accepts the new types and checks their conditions", () => {
  const body = { name: "Ở 4 tặng 1", description: "x", discountType: "FREE_NIGHTS", discountValue: 1, startDate: "2027-01-01", endDate: "2027-01-31", priority: 50, quotaTotal: 10, scope: "ROOM", minNights: 4 };
  assert.deepEqual(validatePromotion(body).errors, []);
  assert.ok(validatePromotion({ ...body, discountType: "FREE_SERVICE" }).errors.length > 0);
});
