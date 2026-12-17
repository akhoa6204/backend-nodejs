import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma.js";
import * as controller from "../src/controllers/promotion.controller.js";
import { promotionResponse } from "../src/presenters/promotion.presenter.js";
import {
  calculatePromotionDiscount,
  calculateRoomTypeAutoDiscount,
  findBookingAutoPromotion,
  findManualPromotion,
  resolvePromotionForBooking,
} from "../src/services/promotion.service.js";
import { adminPromotionsRouter, staffPromotionsRouter } from "../src/routes/promotion.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const methods = ["findFirst", "findMany", "count", "create", "update"];
const originals = {};
test.beforeEach(() => {
  for (const method of methods) originals[method] = prisma.promotion[method];
});
test.afterEach(() => {
  for (const method of methods) prisma.promotion[method] = originals[method];
});

const base = {
  id: 1, name: "Summer", description: "Room promotion", code: "SUMMER",
  discountType: "PERCENTAGE", discountValue: 10,
  startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2026-12-31T00:00:00Z"),
  active: true, autoApplied: false, priority: 80, stackable: true,
  quotaUsed: 0, quotaTotal: 10, scope: "ROOM", minTotal: null,
  maxDiscountAmount: null,
};
const body = {
  name: "Summer", description: "Room promotion", code: "SUMMER",
  discountType: "PERCENTAGE", discountValue: 10,
  startDate: "2026-01-01", endDate: "2026-12-31", autoApplied: false,
  priority: 80, stackable: true, quotaTotal: 10, scope: "ROOM",
  minTotal: 0, maxDiscountAmount: 500,
};
const response = () => {
  const state = {};
  return { state, status(code) { state.status = code; return this; }, json(value) { state.body = value; return this; } };
};
async function invoke(handler, { params = {}, query = {}, requestBody = {} } = {}) {
  const res = response();
  await handler({ params, query, body: requestBody }, res);
  return res.state;
}

test("Java Promotion field contract and enums are exposed", () => {
  const result = promotionResponse(base);
  assert.deepEqual(Object.keys(result), [
    "id", "name", "description", "code", "discountType", "discountValue",
    "startDate", "endDate", "active", "autoApplied", "priority", "stackable",
    "quotaUsed", "quotaTotal", "scope", "minTotal", "maxDiscountAmount",
    "roomTypeIds", "minNights", "minAdvanceDays", "maxAdvanceDays", "giftServiceId", "status",
  ]);
  assert.equal(result.startDate, "2026-01-01");
  assert.deepEqual(swaggerSpec.components.schemas.Promotion.properties.discountType.enum, ["PERCENTAGE", "FIXED_AMOUNT", "FREE_NIGHTS", "FIXED_PRICE", "FREE_SERVICE"]);
  assert.deepEqual(swaggerSpec.components.schemas.Promotion.properties.scope.enum, ["ROOM", "SERVICE", "INVOICE"]);
});

test("create validates Java rules and persists Java fields", async () => {
  assert.equal((await invoke(controller.create, { requestBody: {} })).status, 400);
  prisma.promotion.findFirst = async () => null;
  let data;
  prisma.promotion.create = async (args) => { data = args.data; return { ...base, ...data }; };
  const result = await invoke(controller.create, { requestBody: body });
  assert.equal(result.status, 201);
  assert.equal(data.active, true);
  assert.equal(data.quotaUsed, 0);
  assert.equal(data.discountType, "PERCENTAGE");
  assert.equal(result.body.data.discountValue, 10);
});

test("active-only duplicate code conflicts and code is reusable after soft delete", async () => {
  prisma.promotion.findFirst = async ({ where }) => where.code ? { id: 2 } : null;
  assert.equal((await invoke(controller.create, { requestBody: body })).status, 409);
  prisma.promotion.findFirst = async ({ where }) => where.code ? null : base;
  prisma.promotion.create = async ({ data }) => ({ ...base, ...data, id: 2 });
  assert.equal((await invoke(controller.create, { requestBody: body })).status, 201);
});

test("PATCH updates, validates quota, and DELETE soft-deletes", async () => {
  prisma.promotion.findFirst = async ({ where }) => where.code
    ? null
    : ({ ...base, quotaUsed: 4 });
  assert.equal((await invoke(controller.update, {
    params: { id: "1" }, requestBody: { quotaTotal: 3 },
  })).status, 400);
  let updateData;
  prisma.promotion.update = async ({ data }) => { updateData = data; return { ...base, ...data }; };
  assert.equal((await invoke(controller.update, {
    params: { id: "1" }, requestBody: { scope: "SERVICE", quotaTotal: 10 },
  })).status, 200);
  assert.equal(updateData.scope, "SERVICE");
  await invoke(controller.remove, { params: { id: "1" } });
  assert.deepEqual(updateData, { active: false });
});

test("money calculation supports percentage, fixed amount, rounding, and max discount", () => {
  assert.equal(calculatePromotionDiscount({ ...base, discountValue: 12.345 }, 99.99), 12.34);
  assert.equal(calculatePromotionDiscount({ ...base, discountValue: 50, maxDiscountAmount: 20 }, 100), 20);
  assert.equal(calculatePromotionDiscount({ ...base, discountType: "FIXED_AMOUNT", discountValue: 35 }, 100), 35);
  assert.equal(calculatePromotionDiscount({ ...base, discountType: "FIXED_AMOUNT", discountValue: -5 }, 100), 0);
  assert.equal(calculatePromotionDiscount(base, 0), 0);
});

test("manual and automatic selection preserve active inclusive windows without adding scope filtering", async () => {
  const now = new Date("2026-06-01T00:00:00.000Z");
  const queries = [];
  prisma.promotion.findMany = async (args) => {
    queries.push(args);
    return [];
  };

  await findManualPromotion(" SUMMER ", now);
  await findBookingAutoPromotion(now);

  assert.deepEqual(queries[0].where, {
    active: true,
    autoApplied: false,
    code: { equals: "SUMMER" },
    startDate: { lte: now },
    endDate: { gte: now },
  });
  assert.deepEqual(queries[1].where, {
    active: true,
    autoApplied: true,
    startDate: { lte: now },
    endDate: { gte: now },
  });
  assert.equal(queries.some(({ where }) => Object.hasOwn(where, "scope")), false);
});

test("booking pricing selects one manual and one highest-priority auto against original subtotal", async () => {
  const manual = { ...base, id: 1, autoApplied: false, stackable: true, discountValue: 10 };
  const auto = { ...base, id: 2, autoApplied: true, discountType: "FIXED_AMOUNT", discountValue: 15 };
  let calls = 0;
  prisma.promotion.findMany = async () => (++calls === 1 ? [manual] : [auto]);
  const result = await resolvePromotionForBooking({ totalBefore: 100, promoCode: "SUMMER" });
  assert.equal(result.promotionDiscount, 10);
  assert.equal(result.autoDiscount, 15);
  assert.equal(result.discountAmount, 25);
  assert.deepEqual(result.appliedPromoIds, [1, 2]);
  prisma.promotion.findMany = async () => [{ ...manual, stackable: false }];
  const nonStackable = await resolvePromotionForBooking({ totalBefore: 100, promoCode: "SUMMER" });
  assert.equal(nonStackable.autoPromotion, null);
});

test("RoomType display applies multiple autos in ascending priority and stops after non-stackable", async () => {
  prisma.promotion.findMany = async () => [
    { ...base, id: 1, autoApplied: true, priority: 1, discountValue: 10, stackable: true },
    { ...base, id: 2, autoApplied: true, priority: 2, discountType: "FIXED_AMOUNT", discountValue: 15, stackable: false },
    { ...base, id: 3, autoApplied: true, priority: 3, discountValue: 90, stackable: true },
  ];
  const result = await calculateRoomTypeAutoDiscount({ basePrice: 100 });
  assert.equal(result.discountAmount, 25);
  assert.deepEqual(result.promotions.map(({ id }) => id), [1, 2]);
  prisma.promotion.findMany = async () => [{
    ...base, autoApplied: true, maxDiscountAmount: 0, stackable: true,
  }];
  assert.equal((await calculateRoomTypeAutoDiscount({ basePrice: 100 })).discountAmount, 0);
});

test("Admin CRUD and Staff read-only route contracts are first-class", () => {
  const adminMethods = adminPromotionsRouter.stack.flatMap((layer) => layer.route ? Object.keys(layer.route.methods) : []);
  const staffMethods = staffPromotionsRouter.stack.flatMap((layer) => layer.route ? Object.keys(layer.route.methods) : []);
  assert.deepEqual(adminMethods.sort(), ["delete", "get", "get", "patch", "post"]);
  assert.deepEqual(staffMethods.sort(), ["get", "get"]);
  assert.ok(swaggerSpec.paths["/api/admin/promotions"]);
  assert.ok(swaggerSpec.paths["/api/staff/promotions"]);
  assert.equal(swaggerSpec.paths["/api/promotions"], undefined);
});
