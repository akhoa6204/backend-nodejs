import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import * as controller from "../src/controllers/employee.controller.js";
import { staffEmployeesRouter } from "../src/routes/employee.routes.js";
import { EMPLOYEE_READ_SELECT, presentEmployee } from "../src/presenters/employee.presenter.js";
import { employeeWhere, parseEmployeeListQuery } from "../src/validators/employee.validator.js";
import { permissionsForRole } from "../src/constants/permissions.js";
import { buildOffsetMeta } from "../src/utils/pagination.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const employee = (role) => {
  const map = {
    ADMIN: { position: "MANAGER", isAdmin: true },
    MANAGER: { position: "MANAGER", isAdmin: false },
    RECEPTIONIST: { position: "RECEPTION", isAdmin: false },
    HOUSEKEEPING: { position: "HOUSEKEEPING", isAdmin: false },
  };
  return { id: 10, fullName: "Employee", email: "staff@example.com", phone: null,
    isActive: true, type: "STAFF", staff: map[role] };
};

function response() {
  const state = {};
  return { state, status(code) { state.status = code; return this; }, json(body) { state.body = body; return this; } };
}

async function list(query = {}) {
  const res = response();
  await controller.list({ query, user: { id: 1 } }, res);
  return res.state;
}

async function detail(id) {
  const res = response();
  await controller.getById({ params: { id }, user: { id: 1 } }, res);
  return res.state;
}

function handlers(router, method, path) {
  return router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method])
    ?.route.stack.map((layer) => layer.handle);
}

const original = {};
test.beforeEach(() => {
  original.findMany = prisma.user.findMany;
  original.count = prisma.user.count;
  original.findFirst = prisma.user.findFirst;
});
test.afterEach(() => {
  prisma.user.findMany = original.findMany;
  prisma.user.count = original.count;
  prisma.user.findFirst = original.findFirst;
});

test("employee presenter matches Java UserShortResponse and canonical roles", () => {
  for (const role of ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"]) {
    assert.deepEqual(presentEmployee(employee(role)), {
      id: 10, fullName: "Employee", email: "staff@example.com", phone: null,
      roleName: role, active: true,
    });
  }
  for (const key of ["type", "staff", "position", "isAdmin", "passwordHash", "dob"])
    assert.equal(Object.hasOwn(presentEmployee(employee("ADMIN")), key), false);
});

test("malformed Staff and Customer records cannot be presented as employees", () => {
  for (const record of [
    { ...employee("MANAGER"), type: "CUSTOMER", staff: null },
    { ...employee("MANAGER"), staff: null },
    { ...employee("MANAGER"), staff: { position: "INVALID", isAdmin: false } },
  ]) assert.throws(() => presentEmployee(record), /Employee not found/);
});

test("list query is strict, one-based, and defaults to page 1 limit 10", () => {
  assert.deepEqual(parseEmployeeListQuery({}), { page: 1, limit: 10, skip: 0, q: "", role: null });
  assert.deepEqual(parseEmployeeListQuery({ page: "2", limit: "5", q: " staff " }), { page: 2, limit: 5, skip: 5, q: "staff", role: null });
  for (const query of [
    { page: "0" }, { page: "-1" }, { page: "abc" }, { page: "1.5" },
    { limit: "0" }, { limit: "abc" }, { limit: "101" }, { position: "MANAGER" },
    { role: "RECEPTION" }, { active: "true" }, { sort: "name" },
  ]) assert.throws(() => parseEmployeeListQuery(query));
});

test("employee query excludes Customers and malformed Staff and searches Java fields", () => {
  const where = employeeWhere({ q: "abc", role: null });
  assert.equal(where.type, "STAFF");
  assert.ok(where.staff.is);
  assert.deepEqual(where.OR, [
    { fullName: { contains: "abc" } },
    { email: { contains: "abc" } },
    { phone: { contains: "abc" } },
  ]);
});

test("canonical role filters map to persistence with Admin precedence", () => {
  assert.deepEqual(employeeWhere({ q: "ignored", role: "ADMIN" }).staff, { is: { isAdmin: true } });
  assert.deepEqual(employeeWhere({ q: "ignored", role: "MANAGER" }).staff, { is: { isAdmin: false, position: "MANAGER" } });
  assert.deepEqual(employeeWhere({ q: "ignored", role: "RECEPTIONIST" }).staff, { is: { isAdmin: false, position: "RECEPTION" } });
  assert.deepEqual(employeeWhere({ q: "ignored", role: "HOUSEKEEPING" }).staff, { is: { isAdmin: false, position: "HOUSEKEEPING" } });
  assert.equal(employeeWhere({ q: "ignored", role: "USER" }), null);
  assert.equal(employeeWhere({ q: "ignored", role: "MANAGER" }).OR, undefined, "Java ignores q when role is supplied");
});

test("list uses identical row/count filters, stable order, and top-level pagination", async () => {
  const records = [employee("ADMIN"), { ...employee("RECEPTIONIST"), id: 9 }];
  let rowsArgs;
  let countArgs;
  prisma.user.findMany = async (args) => { rowsArgs = args; return records; };
  prisma.user.count = async (args) => { countArgs = args; return 12; };
  const result = await list({ page: "2", limit: "10", q: "staff" });
  assert.equal(result.status, 200);
  assert.equal(Array.isArray(result.body.data), true);
  assert.equal(result.body.data.items, undefined);
  assert.equal(result.body.data.meta, undefined);
  assert.deepEqual(result.body.pagination, { page: 2, limit: 10, total: 12, totalPages: 2, hasPrev: true, hasNext: false });
  assert.deepEqual(rowsArgs.where, countArgs.where);
  assert.deepEqual(rowsArgs.select, EMPLOYEE_READ_SELECT);
  assert.deepEqual(rowsArgs.orderBy, { id: "desc" });
  assert.equal(rowsArgs.skip, 10);
});

test("empty list and USER role expose Spring-compatible zero totalPages", async () => {
  prisma.user.findMany = async () => [];
  prisma.user.count = async () => 0;
  assert.deepEqual((await list()).body.pagination, { page: 1, limit: 10, total: 0, totalPages: 0, hasPrev: false, hasNext: false });
  let queried = false;
  prisma.user.findMany = async () => { queried = true; return []; };
  const userRole = await list({ role: "USER" });
  assert.equal(queried, false);
  assert.equal(userRole.body.pagination.totalPages, 0);
  assert.equal(buildOffsetMeta({ page: 1, limit: 10, total: 0 }).totalPages, 0);
});

test("detail validates User.id and excludes customer or missing employee", async () => {
  let args;
  prisma.user.findFirst = async (value) => { args = value; return employee("HOUSEKEEPING"); };
  const found = await detail("10");
  assert.equal(found.status, 200);
  assert.equal(found.body.data.roleName, "HOUSEKEEPING");
  assert.deepEqual(args.where.id, 10);
  assert.equal(args.where.type, "STAFF");
  assert.deepEqual(args.select, EMPLOYEE_READ_SELECT);
  for (const id of ["0", "-1", "1.5", "abc", "NaN", " 1"])
    assert.equal((await detail(id)).status, 400);
  prisma.user.findFirst = async () => null;
  assert.equal((await detail("10")).status, 404);
});

test("canonical reads use USER_READ and deprecated routes are absent", () => {
  for (const [method, path] of [["get", "/"], ["get", "/:id"]]) {
    const canonical = handlers(staffEmployeesRouter, method, path);
    assert.equal(canonical[1].requiredPermission, "USER_READ");
  }
  assert.equal(swaggerSpec.paths["/api/admin/employees"], undefined);
  for (const role of ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING", "USER"])
    assert.equal(permissionsForRole(role).includes("USER_READ"), true);
});

test("employee canonical read routes remain unchanged when writes are mounted", () => {
  assert.strictEqual(handlers(staffEmployeesRouter, "get", "/").at(-1), controller.list);
  assert.strictEqual(handlers(staffEmployeesRouter, "get", "/:id").at(-1), controller.getById);
});

test("Swagger documents canonical top-level pagination without admin aliases", () => {
  const canonical = swaggerSpec.paths["/api/staff/employees"].get;
  assert.ok(canonical);
  assert.equal(swaggerSpec.paths["/api/admin/employees"], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/employees/{id}"], undefined);
  const response = canonical.responses[200].content["application/json"].schema;
  assert.equal(response.properties.data.type, "array");
  assert.ok(response.properties.pagination);
  assert.equal(response.properties.data.properties?.items, undefined);
  assert.equal(swaggerSpec.components.schemas.EmployeeShort.properties.dob, undefined);
});

test("employee controller uses centralized responses and logs no returned records", async () => {
  const source = await readFile(new URL("../src/controllers/employee.controller.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.doesNotMatch(source, /logger\.(?:error|warn|info|debug)\([^\n]*(?:employee|employees|passwordHash)/i);
});
