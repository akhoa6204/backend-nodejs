import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";

import * as controller from "../src/controllers/extra-service.controller.js";
import { prisma } from "../src/config/prisma.js";
import { staffExtraServicesRouter } from "../src/routes/extra-service.routes.js";
import {
  createExtraService,
  deleteExtraService,
  updateExtraService,
} from "../src/services/extra-service.service.js";
import {
  validateExtraServiceCreate,
  validateExtraServiceUpdate,
} from "../src/contracts/extra-service.contract.js";
import { permissionsForRole } from "../src/constants/permissions.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const money = (value) => new Prisma.Decimal(value);
const service = (id, name, active = true, overrides = {}) => ({
  id, name, description: `${name} description`, price: money("10.00"),
  type: "SERVICE", isActive: active, createdAt: new Date(), updatedAt: new Date(),
  ...overrides,
});

function harness(initial = []) {
  const state = {
    services: initial.map((item) => ({ ...item })), invoiceItems: [],
    locks: [], transactionOptions: [],
  };
  const matches = (item, where) => {
    if (where.id !== undefined) {
      if (typeof where.id === "object" && item.id === where.id.not) return false;
      if (typeof where.id !== "object" && item.id !== where.id) return false;
    }
    if (where.name !== undefined && item.name !== where.name) return false;
    if (where.isActive !== undefined && item.isActive !== where.isActive) return false;
    return true;
  };
  const serviceClient = {
    findFirst: async ({ where }) => state.services.find((item) => matches(item, where)) ?? null,
    findUnique: async ({ where }) => state.services.find((item) => item.id === where.id) ?? null,
    create: async ({ data }) => {
      const item = service(state.services.length + 1, data.name, data.isActive, data);
      state.services.push(item);
      return item;
    },
    update: async ({ where, data }) => {
      const item = state.services.find((value) => value.id === where.id);
      Object.assign(item, data);
      return item;
    },
  };
  const client = {
    service: serviceClient,
    $queryRaw: async (strings, id) => {
      state.locks.push([strings.join(" ").replace(/\s+/g, " ").trim(), id]);
      return state.services.some((item) => item.id === id) ? [{ id }] : [];
    },
  };
  client.$transaction = async (fn, options) => {
    state.transactionOptions.push(options);
    return fn(client);
  };
  return { client, state };
}

const response = () => {
  const state = { status: null, body: null };
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
};
const handler = (router, method, path) => router.stack.find(
  (layer) => layer.route?.path === path && layer.route.methods[method],
)?.route.stack.at(-1)?.handle;

test("create validation accepts only the canonical body and preserves Decimal(10,2)", () => {
  const result = validateExtraServiceCreate({
    name: " Breakfast ", description: " Daily buffet ",
    basePrice: "99999999.99", type: "SERVICE",
  });
  assert.equal(result.name, "Breakfast");
  assert.equal(result.description, "Daily buffet");
  assert.equal(result.price.toFixed(2), "99999999.99");
  assert.equal(result.type, "SERVICE");
  for (const body of [
    {},
    { name: "x", description: "y", basePrice: 1 },
    { name: " ", description: "y", basePrice: 1, type: "SERVICE" },
    { name: "x", description: " ", basePrice: 1, type: "SERVICE" },
    { name: "x", description: "y", basePrice: -1, type: "SERVICE" },
    { name: "x", description: "y", basePrice: "abc", type: "SERVICE" },
    { name: "x", description: "y", basePrice: "1.001", type: "SERVICE" },
    { name: "x", description: "y", basePrice: "100000000", type: "SERVICE" },
    { name: "x", description: "y", basePrice: 1, type: "service" },
    { name: "x", description: "y", basePrice: 1, type: "SERVICE", price: 1 },
    { name: "x", description: "y", basePrice: 1, type: "SERVICE", isActive: true },
  ]) assert.throws(() => validateExtraServiceCreate(body));
});

test("PATCH accepts canonical partial fields and rejects empty null blank legacy and unknown input", () => {
  assert.deepEqual(validateExtraServiceUpdate({ name: " Spa " }), { name: "Spa" });
  assert.equal(validateExtraServiceUpdate({ basePrice: "12.34" }).price.toFixed(2), "12.34");
  assert.deepEqual(validateExtraServiceUpdate({ description: " New ", type: "EXTRA_FEE" }), {
    description: "New", type: "EXTRA_FEE",
  });
  for (const body of [
    {}, { name: null }, { description: " " }, { basePrice: -1 },
    { basePrice: "1.111" }, { type: "OTHER" }, { price: 1 }, { active: false },
  ]) assert.throws(() => validateExtraServiceUpdate(body));
});

test("create enforces sequential active-name conflict but permits inactive history", async () => {
  const duplicate = harness([service(1, "Spa", true)]);
  await assert.rejects(createExtraService(duplicate.client, {
    name: " Spa ", description: "Relax", basePrice: 25, type: "SERVICE",
  }), { code: "SERVICE_ALREADY_EXISTS" });
  const inactive = harness([service(1, "Spa", false)]);
  const created = await createExtraService(inactive.client, {
    name: " Spa ", description: " Relax ", basePrice: "25.50", type: "SERVICE",
  });
  assert.equal(created.isActive, true);
  assert.equal(created.name, "Spa");
  assert.equal(created.price.toFixed(2), "25.50");
});

test("update supports each canonical field and active duplicate semantics without self-conflict", async () => {
  const { client, state } = harness([
    service(1, "Spa", true), service(2, "Breakfast", true), service(3, "Historic", false),
  ]);
  await updateExtraService(client, 1, { name: "Spa" });
  await assert.rejects(updateExtraService(client, 1, { name: " Breakfast " }), {
    code: "SERVICE_ALREADY_EXISTS",
  });
  const updated = await updateExtraService(client, 1, {
    name: " Historic ", description: " New description ",
    basePrice: "42.75", type: "EXTRA_FEE",
  });
  assert.equal(updated.name, "Historic");
  assert.equal(updated.description, "New description");
  assert.equal(updated.price.toFixed(2), "42.75");
  assert.equal(updated.type, "EXTRA_FEE");
  assert.equal(state.services[2].isActive, false);
  assert.match(state.locks[0][0], /Service WHERE id/);
  assert.deepEqual(state.transactionOptions[0], { isolationLevel: "ReadCommitted" });
  await assert.rejects(updateExtraService(client, 99, { name: "x" }), { code: "SERVICE_NOT_FOUND" });
});

test("delete is soft non-idempotent and preserves historical InvoiceItem snapshots", async () => {
  const { client, state } = harness([service(1, "Spa", true, { price: money("25.50") })]);
  state.invoiceItems.push({
    id: 10, serviceId: 1, description: "Spa", unitPrice: money("25.50"), type: "SERVICE",
  });
  const before = {
    ...state.invoiceItems[0], unitPrice: state.invoiceItems[0].unitPrice.toFixed(2),
  };
  await updateExtraService(client, 1, {
    name: "New Spa", basePrice: "99.00", type: "EXTRA_FEE",
  });
  await deleteExtraService(client, 1);
  assert.equal(state.services[0].isActive, false);
  assert.deepEqual({
    ...state.invoiceItems[0], unitPrice: state.invoiceItems[0].unitPrice.toFixed(2),
  }, before);
  await assert.rejects(deleteExtraService(client, 1), { code: "SERVICE_NOT_FOUND" });
  await assert.rejects(deleteExtraService(client, "x"), { code: "INVALID_ID" });
});

test("write controllers return canonical status envelopes and safe presenters", async () => {
  const { client } = harness();
  const originals = Object.fromEntries(
    ["findFirst", "create", "update"].map((key) => [key, prisma.service[key]]),
  );
  const originalTransaction = prisma.$transaction;
  Object.assign(prisma.service, client.service);
  prisma.$transaction = client.$transaction;
  try {
    const created = response();
    await controller.create({
      body: { name: "Spa", description: "Relax", basePrice: 12.34, type: "SERVICE" },
      user: { id: 1 },
    }, created);
    assert.equal(created.state.status, 201);
    assert.deepEqual(Object.keys(created.state.body.data), [
      "id", "name", "description", "basePrice", "type",
    ]);
    assert.equal(created.state.body.data.basePrice, 12.34);
    const removed = response();
    await controller.remove({ params: { id: "1" }, user: { id: 1 } }, removed);
    assert.deepEqual(removed.state.body, {
      success: true, message: "Delete Service Successfully", data: null,
    });
  } finally {
    Object.assign(prisma.service, originals);
    prisma.$transaction = originalTransaction;
  }
});

test("canonical write routes expose exact handlers", () => {
  for (const [method, path] of [["post", "/"], ["patch", "/:id"], ["delete", "/:id"]])
    assert.equal(typeof handler(staffExtraServicesRouter, method, path), "function");
});

test("write permission catalog leaves Receptionist read-only", () => {
  for (const role of ["ADMIN", "MANAGER"])
    for (const permission of ["EXTRA_SERVICE_CREATE", "EXTRA_SERVICE_UPDATE", "EXTRA_SERVICE_DELETE"])
      assert.equal(permissionsForRole(role).includes(permission), true);
  for (const role of ["RECEPTIONIST", "HOUSEKEEPING", "USER"])
    for (const permission of ["EXTRA_SERVICE_CREATE", "EXTRA_SERVICE_UPDATE", "EXTRA_SERVICE_DELETE"])
      assert.equal(permissionsForRole(role).includes(permission), false);
});

test("Swagger exposes canonical writes only using basePrice", () => {
  const paths = swaggerSpec.paths;
  assert.ok(paths["/api/staff/extra-services"].post.responses[201]);
  assert.ok(paths["/api/staff/extra-services/{id}"].patch.responses[409]);
  assert.ok(paths["/api/staff/extra-services/{id}"].delete.responses[404]);
  assert.equal(paths["/api/admin/services"], undefined);
  assert.equal(paths["/api/admin/services/{id}"], undefined);
  const createSchema = swaggerSpec.components.schemas.ExtraServiceCreateRequest;
  assert.deepEqual(createSchema.required, ["name", "description", "basePrice", "type"]);
  assert.equal(createSchema.additionalProperties, false);
  assert.equal(createSchema.properties.price, undefined);
  const patchSchema = swaggerSpec.components.schemas.ExtraServicePatchRequest;
  assert.equal(patchSchema.minProperties, 1);
  assert.equal(patchSchema.properties.price, undefined);
});
