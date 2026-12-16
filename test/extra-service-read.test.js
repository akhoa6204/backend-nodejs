import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { list, getById } from "../src/controllers/extra-service.controller.js";
import { prisma } from "../src/config/prisma.js";
import { permissionsForRole } from "../src/constants/permissions.js";
import { presentExtraService } from "../src/presenters/extra-service.presenter.js";
import { buildExtraServiceWhere, parseExtraServiceId, parseExtraServiceListQuery } from "../src/validators/extra-service.validator.js";
import { staffExtraServicesRouter } from "../src/routes/extra-service.routes.js";
import { swaggerSpec } from "../src/docs/swagger.js";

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

test("Extra Service presenter exposes one Java-facing safe shape and decimal money", () => {
  const result = presentExtraService({
    id: 9,
    name: "Breakfast",
    description: "Daily buffet",
    price: new Prisma.Decimal("12345.67"),
    type: "SERVICE",
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    invoiceItems: [{ id: 1 }],
  });
  assert.deepEqual(result, {
    id: 9,
    name: "Breakfast",
    description: "Daily buffet",
    basePrice: 12345.67,
    type: "SERVICE",
  });
  for (const field of ["price", "isActive", "createdAt", "updatedAt", "invoiceItems"])
    assert.equal(Object.hasOwn(result, field), false);
});

test("Extra Service list query is strict one-based page 1 limit 10 with max 100", () => {
  assert.deepEqual(parseExtraServiceListQuery({}), {
    page: 1, limit: 10, skip: 0, q: "", type: undefined,
  });
  assert.deepEqual(parseExtraServiceListQuery({ page: "2", limit: "100", q: " spa ", type: "SERVICE" }), {
    page: 2, limit: 100, skip: 100, q: "spa", type: "SERVICE",
  });
  assert.equal(parseExtraServiceListQuery({ type: "EXTRA_FEE" }).type, "EXTRA_FEE");
  for (const page of ["0", "-1", "1.5", "abc"])
    assert.throws(() => parseExtraServiceListQuery({ page }), { code: "INVALID_PAGE" });
  for (const limit of ["0", "-1", "1.5", "abc", "101"])
    assert.throws(() => parseExtraServiceListQuery({ limit }), { code: "INVALID_LIMIT" });
  assert.throws(() => parseExtraServiceListQuery({ type: "service" }), { code: "INVALID_TYPE" });
});

test("Extra Service ID is a strict positive safe integer", () => {
  assert.equal(parseExtraServiceId("12"), 12);
  for (const value of [0, -1, "1.0", "1e2", "x", Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => parseExtraServiceId(value), { code: "INVALID_ID" });
});

test("Extra Service filters combine active name and exact type", () => {
  assert.deepEqual(buildExtraServiceWhere({ q: "Spa", type: "EXTRA_FEE" }), {
    isActive: true,
    type: "EXTRA_FEE",
    name: { contains: "Spa" },
  });
  assert.deepEqual(buildExtraServiceWhere(), { isActive: true });
});

test("canonical reads use the expected handlers and admin aliases are absent", () => {
  assert.equal(typeof handler(staffExtraServicesRouter, "get", "/"), "function");
  assert.equal(typeof handler(staffExtraServicesRouter, "get", "/:id"), "function");
  assert.equal(swaggerSpec.paths["/api/admin/services"], undefined);
});

test("Extra Service read permission matches Java roles", () => {
  for (const role of ["ADMIN", "MANAGER", "RECEPTIONIST"])
    assert.equal(permissionsForRole(role).includes("EXTRA_SERVICE_READ"), true);
  for (const role of ["HOUSEKEEPING", "USER"])
    assert.equal(permissionsForRole(role).includes("EXTRA_SERVICE_READ"), false);
});

test("list handler uses active filters, id DESC, array data and top-level empty pagination", async () => {
  const oldFindMany = prisma.service.findMany;
  const oldCount = prisma.service.count;
  const calls = [];
  prisma.service.findMany = async (args) => { calls.push(["rows", args]); return []; };
  prisma.service.count = async (args) => { calls.push(["count", args]); return 0; };
  try {
    const res = response();
    await list({ query: { q: " spa ", type: "SERVICE" }, user: { id: 1 } }, res);
    assert.equal(res.state.status, 200);
    assert.deepEqual(res.state.body, {
      success: true, message: "OK", data: [],
      pagination: { page: 1, limit: 10, total: 0, totalPages: 0, hasPrev: false, hasNext: false },
    });
    const where = { isActive: true, type: "SERVICE", name: { contains: "spa" } };
    assert.deepEqual(calls, [
      ["rows", { where, skip: 0, take: 10, orderBy: { id: "desc" } }],
      ["count", { where }],
    ]);
  } finally {
    prisma.service.findMany = oldFindMany;
    prisma.service.count = oldCount;
  }
});

test("detail handler masks inactive/missing records and presents active records safely", async () => {
  const oldFindFirst = prisma.service.findFirst;
  const calls = [];
  prisma.service.findFirst = async (args) => {
    calls.push(args);
    return args.where.id === 7 ? {
      id: 7, name: "Spa", description: null,
      price: new Prisma.Decimal("42.75"), type: "SERVICE",
    } : null;
  };
  try {
    const found = response();
    await getById({ params: { id: "7" }, user: { id: 1 } }, found);
    assert.deepEqual(found.state.body.data, {
      id: 7, name: "Spa", description: null, basePrice: 42.75, type: "SERVICE",
    });
    const missing = response();
    await getById({ params: { id: "8" }, user: { id: 1 } }, missing);
    assert.equal(missing.state.status, 404);
    const invalid = response();
    await getById({ params: { id: "1.5" }, user: { id: 1 } }, invalid);
    assert.equal(invalid.state.status, 400);
    assert.deepEqual(calls[0].where, { id: 7, isActive: true });
  } finally {
    prisma.service.findFirst = oldFindFirst;
  }
});

test("OpenAPI exposes the staff read contract without admin aliases", () => {
  const canonical = swaggerSpec.paths["/api/staff/extra-services"].get;
  assert.equal(canonical.deprecated, undefined);
  assert.equal(swaggerSpec.paths["/api/admin/services"], undefined);
  assert.equal(canonical.parameters.find((item) => item.name === "limit").schema.default, 10);
  assert.equal(canonical.parameters.find((item) => item.name === "limit").schema.maximum, 100);
  assert.equal(canonical.responses[200].content["application/json"].schema.properties.data.type, "array");
  assert.ok(canonical.responses[200].content["application/json"].schema.properties.pagination);
  assert.deepEqual(Object.keys(swaggerSpec.components.schemas.ExtraService.properties), [
    "id", "name", "description", "basePrice", "type",
  ]);
  assert.equal(swaggerSpec.components.schemas.ExtraService.properties.price, undefined);
  assert.ok(swaggerSpec.paths["/api/staff/extra-services/{id}"].get.responses[404]);
});
