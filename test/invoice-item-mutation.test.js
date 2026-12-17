import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";

import {
  createInvoiceItem,
  deleteInvoiceItem,
  mapInvoiceItemError,
  parsePositiveId,
  parseQuantity,
  updateInvoiceItemQuantity,
} from "../src/services/invoice-item.service.js";
import { ROLE_PERMISSIONS } from "../src/constants/permissions.js";
import { staffInvoiceRoutes } from "../src/routes/invoice.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const money = (value) => new Prisma.Decimal(value);

function harness({ status = "ACTIVE", serviceType = "SERVICE", serviceActive = true } = {}) {
  const state = {
    invoice: {
      id: 10, bookingId: 20, invoiceCode: "INV_TEST", status,
      subtotal: money(100), discountAmount: money(0), remainingAmount: money(100),
      issuedAt: new Date(), paidAt: null, tax: money(0), paidAmount: money(0),
      createdAt: new Date(), updatedAt: new Date(), invoicePromotions: [], payments: [],
    },
    items: [{
      id: 1, invoiceId: 10, type: "ROOM", description: "Room", quantity: 1,
      unitPrice: money(100), totalPrice: money(100), serviceId: null,
      promotionId: null, createdAt: new Date(), updatedAt: new Date(),
    }],
    services: [{
      id: 5, name: "Breakfast", description: "Current service description",
      price: money(25), type: serviceType, isActive: serviceActive,
    }],
    calls: [],
  };
  let nextId = 2;
  let queue = Promise.resolve();

  const tx = {
    $queryRaw: async (strings, id) => {
      const sql = strings.join("?").replace(/\s+/g, " ").trim();
      state.calls.push(["lock", sql, id]);
      if (sql.includes("Booking")) return id === 20 ? [{ id }] : [];
      if (sql.includes("InvoiceItem")) return state.items.some((item) => item.id === id) ? [{ id }] : [];
      if (sql.includes("Service")) return state.services.some((item) => item.id === id) ? [{ id }] : [];
      return id === 10 ? [{ id }] : [];
    },
    invoice: {
      findUnique: async (args) => {
        state.calls.push(["invoice.find", args]);
        if (args.where.id !== 10) return null;
        if (args.include) return { ...state.invoice, items: [...state.items], payments: [...state.invoice.payments] };
        if (args.select?.bookingId) return { id: 10, bookingId: 20 };
        if (args.select?.status && Object.keys(args.select).length === 2) return { id: 10, status: state.invoice.status };
        return { ...state.invoice, items: [...state.items], invoicePromotions: [], payments: [...state.invoice.payments] };
      },
      update: async (args) => {
        state.calls.push(["invoice.update", args]);
        Object.assign(state.invoice, args.data);
        return { ...state.invoice };
      },
    },
    invoiceItem: {
      findUnique: async (args) => {
        const item = state.items.find((value) => value.id === args.where.id);
        if (!item) return null;
        if (args.select?.invoice) return { id: item.id, invoiceId: item.invoiceId, invoice: { bookingId: 20 } };
        return { ...item };
      },
      findFirst: async (args) => state.items.find((item) =>
        item.invoiceId === args.where.invoiceId && item.serviceId === args.where.serviceId
        && item.type === args.where.type) ?? null,
      create: async ({ data }) => {
        const item = { id: nextId++, promotionId: null, createdAt: new Date(), updatedAt: new Date(), ...data };
        state.items.push(item);
        state.calls.push(["item.create", { data }]);
        return item;
      },
      update: async ({ where, data }) => {
        const item = state.items.find((value) => value.id === where.id);
        if (!item) { const error = new Error("missing"); error.code = "P2025"; throw error; }
        Object.assign(item, data);
        state.calls.push(["item.update", { where, data }]);
        return item;
      },
      delete: async ({ where }) => {
        const index = state.items.findIndex((value) => value.id === where.id);
        if (index < 0) { const error = new Error("missing"); error.code = "P2025"; throw error; }
        state.calls.push(["item.delete", { where }]);
        return state.items.splice(index, 1)[0];
      },
    },
    service: { findUnique: async ({ where }) => state.services.find((value) => value.id === where.id) ?? null },
  };
  const client = {
    ...tx,
    $transaction: (fn) => {
      const result = queue.then(() => fn(tx));
      queue = result.catch(() => {});
      return result;
    },
  };
  return { client, state };
}

test("SERVICE and EXTRA_FEE create authoritative SERVICE/FEE snapshots", async () => {
  for (const [serviceType, itemType] of [["SERVICE", "SERVICE"], ["EXTRA_FEE", "FEE"]]) {
    const { client, state } = harness({ serviceType });
    await createInvoiceItem(client, { invoiceId: 10, serviceId: 5, price: 1 });
    const item = state.items.find((value) => value.serviceId === 5);
    assert.equal(item.type, itemType);
    assert.equal(item.description, "Breakfast");
    assert.ok(item.unitPrice.equals(25));
    assert.ok(item.totalPrice.equals(25));
  }
});

test("same Service increments exactly one and preserves stored price snapshot", async () => {
  const { client, state } = harness();
  await createInvoiceItem(client, { invoiceId: 10, serviceId: 5 });
  state.services[0].price = money(999);
  await createInvoiceItem(client, { invoiceId: 10, serviceId: 5 });
  const item = state.items.find((value) => value.serviceId === 5);
  assert.equal(item.quantity, 2);
  assert.ok(item.unitPrice.equals(25));
  assert.ok(item.totalPrice.equals(50));
});

test("missing and inactive Services reject instead of silently skipping", async () => {
  const missing = harness();
  await assert.rejects(createInvoiceItem(missing.client, { invoiceId: 10, serviceId: 99 }), { code: "SERVICE_NOT_FOUND" });
  const inactive = harness({ serviceActive: false });
  await assert.rejects(createInvoiceItem(inactive.client, { invoiceId: 10, serviceId: 5 }), { code: "SERVICE_INACTIVE" });
  assert.equal(mapInvoiceItemError({ ...new Error(), name: "x" }).status, 500);
});

test("IDs and quantities require positive safe integers", () => {
  for (const value of [0, -1, 1.5, "bad", Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => parsePositiveId(value, "id"), { code: "INVALID_ID" });
    assert.throws(() => parseQuantity(value), { code: "INVALID_QUANTITY" });
  }
  assert.equal(parseQuantity("3"), 3);
});

test("unknown Invoice and terminal DONE/CANCELLED reject without mutation", async () => {
  const missing = harness();
  await assert.rejects(createInvoiceItem(missing.client, { invoiceId: 99, serviceId: 5 }), { code: "INVOICE_NOT_FOUND" });
  for (const status of ["DONE", "CANCELLED"]) {
    const { client, state } = harness({ status });
    await assert.rejects(createInvoiceItem(client, { invoiceId: 10, serviceId: 5 }), { code: "INVOICE_TERMINAL" });
    assert.equal(state.items.length, 1);
  }
});

test("SERVICE and FEE quantity update uses stored unitPrice", async () => {
  for (const serviceType of ["SERVICE", "EXTRA_FEE"]) {
    const { client, state } = harness({ serviceType });
    await createInvoiceItem(client, { invoiceId: 10, serviceId: 5 });
    const item = state.items.find((value) => value.serviceId === 5);
    state.services[0].price = money(500);
    await updateInvoiceItemQuantity(client, { itemId: item.id, quantity: 3 });
    assert.equal(item.quantity, 3);
    assert.ok(item.unitPrice.equals(25));
    assert.ok(item.totalPrice.equals(75));
  }
});

test("minibar bills as a service and compensation as a tax-exempt fee", async () => {
  for (const [serviceType, type, taxExempt] of [["MINIBAR", "SERVICE", false], ["COMPENSATION", "FEE", true]]) {
    const { client, state } = harness({ serviceType });
    await createInvoiceItem(client, { invoiceId: 10, serviceId: 5 });
    const item = state.items.find((value) => value.serviceId === 5);
    assert.equal(item.type, type);
    assert.equal(item.taxExempt, taxExempt);
  }
});

test("ROOM/TAX updates and deletes are explicit conflicts", async () => {
  for (const type of ["ROOM", "TAX"]) {
    const { client, state } = harness();
    state.items[0].type = type;
    await assert.rejects(updateInvoiceItemQuantity(client, { itemId: 1, quantity: 2 }), { code: "INVOICE_ITEM_PROTECTED" });
    await assert.rejects(deleteInvoiceItem(client, { itemId: 1 }), { code: "INVOICE_ITEM_PROTECTED" });
    assert.equal(state.items.length, 1);
  }
});

test("unknown item and terminal parent reject update/delete", async () => {
  const missing = harness();
  await assert.rejects(updateInvoiceItemQuantity(missing.client, { itemId: 99, quantity: 2 }), { code: "INVOICE_ITEM_NOT_FOUND" });
  await assert.rejects(deleteInvoiceItem(missing.client, { itemId: 99 }), { code: "INVOICE_ITEM_NOT_FOUND" });
  for (const status of ["DONE", "CANCELLED"]) {
    const { client, state } = harness({ status });
    state.items[0].type = "SERVICE";
    await assert.rejects(updateInvoiceItemQuantity(client, { itemId: 1, quantity: 2 }), { code: "INVOICE_TERMINAL" });
    await assert.rejects(deleteInvoiceItem(client, { itemId: 1 }), { code: "INVOICE_TERMINAL" });
  }
});

test("SERVICE/FEE delete recalculates all item types and preserves Invoice status", async () => {
  const { client, state } = harness();
  await createInvoiceItem(client, { invoiceId: 10, serviceId: 5 });
  const item = state.items.find((value) => value.serviceId === 5);
  await deleteInvoiceItem(client, { itemId: item.id });
  assert.equal(state.items.some((value) => value.id === item.id), false);
  assert.ok(state.invoice.subtotal.equals(100));
  assert.equal(state.invoice.status, "ACTIVE");
  assert.equal(state.calls.some(([name, args]) => name === "invoice.update" && Object.hasOwn(args.data, "status")), false);
});

test("locks are Booking then Invoice then Service for create and target item for update", async () => {
  const { client, state } = harness();
  await createInvoiceItem(client, { invoiceId: 10, serviceId: 5 });
  let locks = state.calls.filter(([name]) => name === "lock");
  assert.match(locks[0][1], /Booking/);
  assert.match(locks[1][1], /Invoice WHERE/);
  assert.match(locks[2][1], /Service/);
  const item = state.items.find((value) => value.serviceId === 5);
  state.calls.length = 0;
  await updateInvoiceItemQuantity(client, { itemId: item.id, quantity: 2 });
  locks = state.calls.filter(([name]) => name === "lock");
  assert.match(locks[0][1], /Booking/);
  assert.match(locks[1][1], /Invoice WHERE/);
  assert.match(locks[2][1], /InvoiceItem/);
  assert.ok(state.calls.some(([name, args]) => name === "invoice.find" && args.include?.payments));
});

test("concurrent same-Service POSTs serialize without lost increments", async () => {
  const { client, state } = harness();
  await Promise.all([
    createInvoiceItem(client, { invoiceId: 10, serviceId: 5 }),
    createInvoiceItem(client, { invoiceId: 10, serviceId: 5 }),
  ]);
  const matches = state.items.filter((value) => value.serviceId === 5);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].quantity, 2);
});

test("POST vs PATCH and DELETE vs PATCH resolve in serialized order", async () => {
  const first = harness();
  await createInvoiceItem(first.client, { invoiceId: 10, serviceId: 5 });
  const item = first.state.items.find((value) => value.serviceId === 5);
  await Promise.all([
    updateInvoiceItemQuantity(first.client, { itemId: item.id, quantity: 4 }),
    createInvoiceItem(first.client, { invoiceId: 10, serviceId: 5 }),
  ]);
  assert.equal(item.quantity, 5);

  const second = harness();
  await createInvoiceItem(second.client, { invoiceId: 10, serviceId: 5 });
  const deleting = second.state.items.find((value) => value.serviceId === 5);
  const results = await Promise.allSettled([
    deleteInvoiceItem(second.client, { itemId: deleting.id }),
    updateInvoiceItemQuantity(second.client, { itemId: deleting.id, quantity: 2 }),
  ]);
  assert.deepEqual(results.map((value) => value.status), ["fulfilled", "rejected"]);
  assert.equal(results[1].reason.code, "INVOICE_ITEM_NOT_FOUND");
});

test("RBAC, routes and OpenAPI expose only the granular staff contracts", () => {
  for (const role of ["ADMIN", "MANAGER", "RECEPTIONIST"]) {
    assert.ok(ROLE_PERMISSIONS[role].includes("INVOICE_ITEM_CREATE"));
    assert.ok(ROLE_PERMISSIONS[role].includes("INVOICE_ITEM_UPDATE"));
    assert.ok(ROLE_PERMISSIONS[role].includes("INVOICE_ITEM_DELETE"));
  }
  for (const role of ["USER", "HOUSEKEEPING"]) {
    assert.equal(ROLE_PERMISSIONS[role].includes("INVOICE_ITEM_CREATE"), false);
  }
  const layers = staffInvoiceRoutes.stack.filter((layer) => layer.route).map((layer) => ({
    path: layer.route.path,
    methods: Object.keys(layer.route.methods),
  }));
  assert.deepEqual(layers, [
    { path: "/:invoiceId/print", methods: ["get"] },
    { path: "/:invoiceId/email", methods: ["post"] },
    { path: "/:invoiceId/invoice-items", methods: ["post"] },
    { path: "/invoice-items/:itemId", methods: ["patch"] },
    { path: "/invoice-items/:itemId", methods: ["delete"] },
  ]);
  assert.equal(swaggerSpec.paths["/api/admin/invoices/{id}"].patch, undefined);
  assert.ok(swaggerSpec.paths["/api/staff/invoices/{invoiceId}/invoice-items"].post);
});
