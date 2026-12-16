import assert from "node:assert/strict";
import test from "node:test";

import { list } from "../src/controllers/amenity.controller.js";
import { swaggerSpec } from "../src/docs/swagger.js";
import { prisma } from "../src/config/prisma.js";
import { amenitiesRouter } from "../src/routes/amenity.routes.js";
import { permissionsForRole } from "../src/constants/permissions.js";

const response = () => {
  const state = { status: null, body: null };
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
};

const route = () => amenitiesRouter.stack.find(
  (layer) => layer.route?.path === "/" && layer.route.methods.get,
).route;

test("Amenity route uses auth, AMENITY_READ and one shared list handler", () => {
  const handles = route().stack.map((layer) => layer.handle);
  assert.equal(handles.at(-1), list);
  assert.equal(handles.some((handle) => handle.requiredPermission === "AMENITY_READ"), true);
  assert.equal(handles.some((handle) => handle.requiredRoles), false);
});

test("Amenity permission matrix matches Java", () => {
  for (const role of ["ADMIN", "MANAGER", "RECEPTIONIST", "USER", "CUSTOMER"])
    assert.equal(permissionsForRole(role).includes("AMENITY_READ"), true, role);
  assert.equal(permissionsForRole("HOUSEKEEPING").includes("AMENITY_READ"), false);
});

test("Amenity endpoint permission middleware allows Java roles and rejects housekeeping/anonymous", () => {
  const permission = route().stack
    .map((layer) => layer.handle)
    .find((handle) => handle.requiredPermission === "AMENITY_READ");
  const run = (user) => {
    const res = response();
    let nextCalled = false;
    permission({ user }, res, () => { nextCalled = true; });
    return { ...res.state, nextCalled };
  };
  for (const role of ["ADMIN", "MANAGER", "RECEPTIONIST", "USER", "CUSTOMER"])
    assert.equal(run({ role }).nextCalled, true, role);
  assert.equal(run({ role: "HOUSEKEEPING" }).status, 403);
  assert.equal(run(null).status, 401);
});

test("Amenity list selects id/label, orders id ASC and returns top-level pagination", async () => {
  const oldFindMany = prisma.amenity.findMany;
  const oldCount = prisma.amenity.count;
  const calls = [];
  prisma.amenity.findMany = async (args) => {
    calls.push(["items", args]);
    return [{ id: 6, label: "Balcony" }, { id: 7, label: "Hair Dryer" }];
  };
  prisma.amenity.count = async () => { calls.push(["count"]); return 12; };
  try {
    const res = response();
    await list({ query: { page: "2", limit: "5" }, user: { id: 9 } }, res);
    assert.equal(res.state.status, 200);
    assert.deepEqual(res.state.body, {
      success: true,
      message: "OK",
      data: [{ id: "6", label: "Balcony" }, { id: "7", label: "Hair Dryer" }],
      pagination: {
        page: 2, limit: 5, total: 12, totalPages: 3, hasPrev: true, hasNext: true,
      },
    });
    assert.equal(Array.isArray(res.state.body.data), true);
    assert.equal(res.state.body.data.items, undefined);
    assert.deepEqual(calls, [
      ["items", {
        select: { id: true, label: true }, skip: 5, take: 5, orderBy: { id: "asc" },
      }],
      ["count"],
    ]);
  } finally {
    prisma.amenity.findMany = oldFindMany;
    prisma.amenity.count = oldCount;
  }
});

test("Amenity list defaults pagination and permits valid empty pages", async () => {
  const oldFindMany = prisma.amenity.findMany;
  const oldCount = prisma.amenity.count;
  prisma.amenity.findMany = async (args) => {
    assert.equal(args.skip, 0);
    assert.equal(args.take, 50);
    return [];
  };
  prisma.amenity.count = async () => 0;
  try {
    const res = response();
    await list({ query: {}, user: { id: 1 } }, res);
    assert.deepEqual(res.state.body.data, []);
    assert.deepEqual(res.state.body.pagination, {
      page: 1, limit: 50, total: 0, totalPages: 0, hasPrev: false, hasNext: false,
    });
  } finally {
    prisma.amenity.findMany = oldFindMany;
    prisma.amenity.count = oldCount;
  }
});

test("Amenity strict pagination errors remain exact and never query Prisma", async () => {
  const oldFindMany = prisma.amenity.findMany;
  prisma.amenity.findMany = async () => assert.fail("Prisma must not be queried");
  try {
    const cases = [
      [{ page: "0" }, "page must be a positive integer"],
      [{ page: "-1" }, "page must be a positive integer"],
      [{ page: "1.5" }, "page must be a positive integer"],
      [{ page: 2 }, "page must be a positive integer"],
      [{ limit: "abc" }, "limit must be a positive integer"],
      [{ limit: "101" }, "limit must not exceed 100"],
    ];
    for (const [query, message] of cases) {
      const res = response();
      await list({ query, user: { id: 1 } }, res);
      assert.equal(res.state.status, 400);
      assert.deepEqual(res.state.body, { success: false, message });
    }
  } finally {
    prisma.amenity.findMany = oldFindMany;
}
});

test("Amenities OpenAPI exposes only the canonical staff contract", () => {
  const canonical = swaggerSpec.paths["/api/staff/amenities"].get;
  assert.equal(canonical.deprecated, undefined);
  assert.equal(swaggerSpec.paths["/api/admin/amenities"], undefined);
  assert.equal(canonical.parameters.find(({ name }) => name === "page").schema.default, 1);
  assert.equal(canonical.parameters.find(({ name }) => name === "limit").schema.default, 50);
  assert.equal(canonical.parameters.find(({ name }) => name === "limit").schema.maximum, 100);
  const schema = canonical.responses[200].content["application/json"].schema;
  assert.equal(schema.properties.data.type, "array");
  assert.ok(schema.properties.pagination);
  assert.deepEqual(Object.keys(swaggerSpec.components.schemas.AmenityResponse.properties), ["id", "label"]);
  assert.equal(swaggerSpec.components.schemas.AmenityResponse.properties.id.type, "string");
});

test("Amenities expose no write, detail, or admin alias operation", () => {
  const item = swaggerSpec.paths["/api/staff/amenities"];
  for (const method of ["post", "put", "patch", "delete"])
    assert.equal(item[method], undefined);
  assert.equal(swaggerSpec.paths["/api/staff/amenities/{id}"], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/amenities"], undefined);
});
