import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import {
  chargeInspection,
  getInspection,
  parseInspectionItems,
  setInspectionWaiver,
} from "../src/services/inspection.service.js";

const task = { id: 5, type: "INSPECTION", status: "IN_PROGRESS", bookingId: 9, roomId: 2 };
const policy = (waiverRequiresApproval = true) => ({ setting: { findUnique: async () => ({ value: { waiverRequiresApproval } }) } });

test("checklist starts from the minibar list plus fixed lines", async () => {
  const client = {
    ...policy(),
    housekeepingTask: { findUnique: async () => task },
    inspectionItem: { findMany: async () => [] },
    service: { findMany: async () => [{ id: 3, name: "Nước suối", price: new Prisma.Decimal(20000), type: "MINIBAR" }] },
  };
  const result = await getInspection(5, { client });
  assert.equal(result.saved, false);
  assert.equal(result.items[0].label, "Nước suối");
  assert.equal(result.items[0].service.price, 20000);
  assert.ok(result.items.some((item) => item.category === "LOST_FOUND"));
});

test("only INSPECTION tasks have a checklist", async () => {
  const client = { housekeepingTask: { findUnique: async () => ({ ...task, type: "CLEANING" }) } };
  await assert.rejects(getInspection(5, { client }), (error) => error.code === "NOT_AN_INSPECTION");
});

test("lines are validated and chargeable statuses need a quantity", () => {
  const items = parseInspectionItems({ items: [{ category: "MINIBAR", label: "Bia", status: "USED", quantity: 2, serviceId: 3 }] });
  assert.deepEqual(items[0], { id: null, category: "MINIBAR", label: "Bia", status: "USED", quantity: 2, note: null, serviceId: 3, sortOrder: 0 });
  assert.throws(() => parseInspectionItems({ items: [{ category: "LINEN", label: "Khăn", status: "DAMAGED" }] }), (error) => error.code === "QUANTITY_REQUIRED");
  assert.throws(() => parseInspectionItems({ items: [{ category: "X", label: "A" }] }), (error) => error.code === "INVALID_CATEGORY");
  assert.throws(() => parseInspectionItems({ items: [] }), (error) => error.code === "ITEMS_REQUIRED");
});

test("waiving a charge needs a manager when the policy says so", async () => {
  const client = { ...policy(true), housekeepingTask: { findUnique: async () => task } };
  await assert.rejects(
    setInspectionWaiver(5, 1, { waived: true }, { client, user: { id: 1, roleName: "RECEPTIONIST" } }),
    (error) => error.status === 403,
  );
});

test("charging posts priced lines to the invoice, compensation without tax", async () => {
  const created = [];
  const linked = [];
  const price = (value) => new Prisma.Decimal(value);
  const tx = {
    $queryRaw: async () => [],
    booking: { findUnique: async () => ({ status: "CHECKED_IN", invoice: { id: 40, status: "ACTIVE" } }) },
    inspectionItem: {
      findMany: async () => [
        { id: 1, serviceId: 3, label: "Bia", quantity: 2, service: { price: price(30000), type: "MINIBAR" } },
        { id: 2, serviceId: 4, label: "Khăn tắm", quantity: 1, service: { price: price(150000), type: "COMPENSATION" } },
      ],
      update: async ({ where, data }) => linked.push([where.id, data.invoiceItemId]),
    },
    invoiceItem: { create: async ({ data }) => { created.push(data); return { id: 100 + created.length }; } },
    invoice: {
      findUnique: async () => ({ id: 40, items: [], payments: [], discountAmount: 0, taxRates: null }),
      update: async () => ({ id: 40 }),
    },
  };
  const client = {
    ...policy(),
    $transaction: (fn) => fn(tx),
    housekeepingTask: { findUnique: async () => task },
    inspectionItem: { findMany: async () => [] },
    service: { findMany: async () => [] },
  };
  await chargeInspection(5, { client });
  assert.deepEqual(created.map((item) => [item.description, item.quantity, item.totalPrice.toFixed(), item.taxExempt]), [
    ["Kiểm phòng: Bia", 2, "60000", false],
    ["Kiểm phòng: Khăn tắm", 1, "150000", true],
  ]);
  assert.deepEqual(linked, [[1, 101], [2, 102]]);
});
