import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import bcrypt from "bcryptjs";

import { prisma } from "../src/config/prisma.js";
import * as controller from "../src/controllers/employee.controller.js";
import { staffEmployeesRouter } from "../src/routes/employee.routes.js";
import { EMPLOYEE_READ_SELECT } from "../src/presenters/employee.presenter.js";
import {
  employeeRolePersistence,
  parseEmployeeCreateBody,
  parseEmployeePasswordBody,
  parseEmployeeUpdateBody,
} from "../src/validators/employee.validator.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const existing = {
  id: 10, fullName: "Employee", email: "staff@example.com", phone: "0900000000",
  isActive: true, type: "STAFF", staff: { position: "RECEPTION", isAdmin: false },
};

function response() {
  const state = {};
  return { state, status(code) { state.status = code; return this; }, json(body) { state.body = body; return this; } };
}

async function invoke(handler, { id = "10", body = {} } = {}) {
  const res = response();
  await handler({ params: { id }, body, user: { id: 1 } }, res);
  return res.state;
}

function handlers(router, method, path) {
  return router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method])
    ?.route.stack.map((layer) => layer.handle);
}

const original = {};
test.beforeEach(() => {
  original.findUnique = prisma.user.findUnique;
  original.findFirst = prisma.user.findFirst;
  original.update = prisma.user.update;
  original.transaction = prisma.$transaction;
});
test.afterEach(() => {
  prisma.user.findUnique = original.findUnique;
  prisma.user.findFirst = original.findFirst;
  prisma.user.update = original.update;
  prisma.$transaction = original.transaction;
});

test("canonical employee role mapping always overwrites position and admin bit", () => {
  assert.deepEqual(employeeRolePersistence("RECEPTIONIST"), { position: "RECEPTION", isAdmin: false });
  assert.deepEqual(employeeRolePersistence("HOUSEKEEPING"), { position: "HOUSEKEEPING", isAdmin: false });
  assert.deepEqual(employeeRolePersistence("MANAGER"), { position: "MANAGER", isAdmin: false });
  assert.deepEqual(employeeRolePersistence("ADMIN"), { position: "MANAGER", isAdmin: true });
  assert.equal(employeeRolePersistence("USER"), null);
});

test("create body is strict and rejects persistence fields, USER, and unsafe passwords", () => {
  const valid = { fullName: " Staff ", email: " staff@example.com ", phone: "0900000000", role: "RECEPTIONIST", password: "password-123" };
  assert.deepEqual(parseEmployeeCreateBody(valid), { ...valid, fullName: "Staff", email: "staff@example.com" });
  for (const body of [
    {}, { ...valid, password: undefined }, { ...valid, password: " " },
    { ...valid, password: "short" }, { ...valid, role: "USER" },
    { ...valid, role: "RECEPTION" }, { ...valid, role: "manager" },
    { ...valid, phone: "123" }, { ...valid, email: "invalid" },
    { ...valid, position: "RECEPTION" }, { ...valid, isAdmin: true },
    { ...valid, type: "STAFF" }, { ...valid, active: true },
  ]) assert.throws(() => parseEmployeeCreateBody(body));
});

test("create atomically persists active STAFF plus role and returns safe presenter", async () => {
  let userData;
  let staffData;
  prisma.user.findUnique = async () => null;
  prisma.$transaction = async (work) => work({
    user: { create: async ({ data }) => {
      userData = data;
      return { id: 10, fullName: data.fullName, email: data.email, phone: data.phone, isActive: true, type: data.type };
    } },
    staff: { create: async ({ data }) => { staffData = data; return { position: data.position, isAdmin: data.isAdmin }; } },
  });
  const result = await invoke(controller.create, { body: {
    fullName: "Employee", email: "staff@example.com", phone: "0900000000",
    role: "ADMIN", password: "password-123",
  } });
  assert.equal(result.status, 201);
  assert.equal(userData.type, "STAFF");
  assert.equal(await bcrypt.compare("password-123", userData.passwordHash), true);
  assert.deepEqual(staffData, { userId: 10, position: "MANAGER", isAdmin: true });
  assert.deepEqual(result.body.data, { id: 10, fullName: "Employee", email: "staff@example.com", phone: "0900000000", roleName: "ADMIN", active: true });
  assert.equal(JSON.stringify(result.body).includes("password-123"), false);
  assert.equal(result.body.data.passwordHash, undefined);
});

test("same phone is allowed and create checks only unique email", async () => {
  let precheck;
  prisma.user.findUnique = async (args) => { precheck = args; return null; };
  prisma.$transaction = async (work) => work({
    user: { create: async ({ data }) => ({ id: 11, ...data, isActive: true }) },
    staff: { create: async ({ data }) => ({ position: data.position, isAdmin: data.isAdmin }) },
  });
  assert.equal((await invoke(controller.create, { body: {
    fullName: "Other", email: "other@example.com", phone: existing.phone,
    role: "MANAGER", password: "password-123",
  } })).status, 201);
  assert.deepEqual(precheck, { where: { email: "other@example.com" }, select: { id: true } });
});

test("duplicate email precheck and P2002 race both return clean 409", async () => {
  const body = { fullName: "Employee", email: "staff@example.com", phone: "0900000000", role: "MANAGER", password: "password-123" };
  prisma.user.findUnique = async () => ({ id: 2 });
  assert.equal((await invoke(controller.create, { body })).status, 409);
  prisma.user.findUnique = async () => null;
  prisma.$transaction = async () => { const error = new Error("unique"); error.code = "P2002"; throw error; };
  assert.equal((await invoke(controller.create, { body })).status, 409);
});

test("Staff creation failure rolls back the preceding User create", async () => {
  let committedUsers = 0;
  prisma.user.findUnique = async () => null;
  prisma.$transaction = async (work) => {
    let stagedUsers = 0;
    try {
      await work({
        user: { create: async ({ data }) => { stagedUsers += 1; return { id: 12, ...data, isActive: true }; } },
        staff: { create: async () => { throw new Error("staff failed"); } },
      });
      committedUsers += stagedUsers;
    } catch (error) {
      stagedUsers = 0;
      throw error;
    }
  };
  const result = await invoke(controller.create, { body: {
    fullName: "Employee", email: "rollback@example.com", phone: "0900000000",
    role: "MANAGER", password: "password-123",
  } });
  assert.equal(result.status, 500);
  assert.equal(committedUsers, 0);
});

test("update parser enforces optional active and canonical fields", () => {
  assert.deepEqual(parseEmployeeUpdateBody({ active: false }), { active: false });
  assert.deepEqual(parseEmployeeUpdateBody({ role: "ADMIN" }), { role: "ADMIN" });
  for (const body of [{}, { active: "false" }, { active: null }, { role: "USER" },
    { role: "RECEPTION" }, { isActive: false }, { position: "MANAGER" },
    { password: "password-123" }, { phone: "1" }])
    assert.throws(() => parseEmployeeUpdateBody(body));
});

test("role transition matrix clears stale admin privilege and returns canonical role", async () => {
  prisma.user.findFirst = async () => existing;
  prisma.user.findUnique = async () => null;
  for (const role of ["MANAGER", "RECEPTIONIST", "ADMIN", "HOUSEKEEPING"]) {
    let args;
    prisma.user.update = async (value) => {
      args = value;
      const mapped = value.data.staff.update;
      return { ...existing, staff: mapped };
    };
    const result = await invoke(controller.update, { body: { role } });
    assert.equal(result.status, 200);
    assert.deepEqual(args.data.staff.update, employeeRolePersistence(role));
    assert.equal(result.body.data.roleName, role);
  }
});

test("active and role update is one atomic nested write; omission preserves active", async () => {
  prisma.user.findFirst = async () => existing;
  prisma.user.findUnique = async () => null;
  let args;
  prisma.user.update = async (value) => { args = value; return { ...existing, isActive: value.data.isActive, staff: value.data.staff.update }; };
  assert.equal((await invoke(controller.update, { body: { role: "HOUSEKEEPING", active: false } })).status, 200);
  assert.equal(args.data.isActive, false);
  assert.deepEqual(args.data.staff.update, { position: "HOUSEKEEPING", isAdmin: false });
  prisma.user.update = async (value) => { args = value; return { ...existing, fullName: value.data.fullName }; };
  await invoke(controller.update, { body: { fullName: "Renamed" } });
  assert.equal(Object.hasOwn(args.data, "isActive"), false);
  assert.equal(Object.hasOwn(args.data, "staff"), false);
  assert.deepEqual(args.select, EMPLOYEE_READ_SELECT);
});

test("update allows own email and maps other-owner or P2002 conflicts to 409", async () => {
  prisma.user.findFirst = async () => existing;
  prisma.user.update = async ({ data }) => ({ ...existing, ...data });
  prisma.user.findUnique = async () => ({ id: 11 });
  assert.equal((await invoke(controller.update, { body: { email: "other@example.com" } })).status, 409);
  prisma.user.findUnique = async () => null;
  prisma.user.update = async () => { const error = new Error("unique"); error.code = "P2002"; throw error; };
  assert.equal((await invoke(controller.update, { body: { email: "race@example.com" } })).status, 409);
  prisma.user.update = async ({ data }) => ({ ...existing, ...data });
  assert.equal((await invoke(controller.update, { body: { email: existing.email } })).status, 200);
});

test("update and reset reject invalid IDs, Customers, and missing employees", async () => {
  for (const handler of [controller.update, controller.changePassword]) {
    for (const id of ["0", "-1", "1.5", "abc", "NaN"])
      assert.equal((await invoke(handler, { id, body: handler === controller.update ? { active: true } : { password: "password-123" } })).status, 400);
    prisma.user.findFirst = async () => null;
    assert.equal((await invoke(handler, { body: handler === controller.update ? { active: true } : { password: "password-123" } })).status, 404);
  }
});

test("administrator password reset accepts only password, hashes it, and returns no secret", async () => {
  assert.deepEqual(parseEmployeePasswordBody({ password: " password-123 " }), { password: " password-123 " });
  for (const body of [{}, { password: " " }, { password: "short" }, { newPassword: "password-123" }, { password: "password-123", extra: true }])
    assert.throws(() => parseEmployeePasswordBody(body));
  let hash;
  prisma.user.findFirst = async () => ({ id: 10 });
  prisma.user.update = async ({ data }) => { hash = data.passwordHash; return { id: 10 }; };
  const result = await invoke(controller.changePassword, { body: { password: "replacement-password" } });
  assert.equal(result.status, 200);
  assert.equal(await bcrypt.compare("replacement-password", hash), true);
  assert.equal(JSON.stringify(result.body).includes("replacement-password"), false);
});

test("canonical employee writes use exact permissions", () => {
  const cases = [
    ["post", "/", "USER_CREATE"],
    ["patch", "/:id", "USER_UPDATE"],
    ["patch", "/:id/password", "USER_UPDATE"],
  ];
  for (const [method, canonicalPath, permission] of cases) {
    const canonical = handlers(staffEmployeesRouter, method, canonicalPath);
    assert.equal(canonical[1].requiredPermission, permission);
  }
});

test("Swagger exposes only canonical employee write fields and no admin aliases", () => {
  const schemas = swaggerSpec.components.schemas;
  assert.deepEqual(schemas.EmployeeRole.enum, ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"]);
  assert.deepEqual(schemas.EmployeeCreateRequest.required, ["fullName", "phone", "email", "role", "password"]);
  assert.deepEqual(Object.keys(schemas.EmployeeCreateRequest.properties).sort(), ["email", "fullName", "password", "phone", "role"]);
  assert.deepEqual(Object.keys(schemas.EmployeePatchRequest.properties).sort(), ["active", "email", "fullName", "phone", "role"]);
  assert.deepEqual(Object.keys(schemas.EmployeeResetPasswordRequest.properties), ["password"]);
  assert.ok(swaggerSpec.paths["/api/staff/employees"].post);
  assert.ok(swaggerSpec.paths["/api/staff/employees/{id}"].patch);
  assert.ok(swaggerSpec.paths["/api/staff/employees/{id}/password"].patch);
  assert.equal(swaggerSpec.paths["/api/admin/employees"], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/employees/{id}"], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/employees/{id}/reset-password"], undefined);
});

test("employee writes use centralized responses and never log or return passwords", async () => {
  const source = await readFile(new URL("../src/controllers/employee.controller.js", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/services/employee.service.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.doesNotMatch(source, /logger\.(?:error|warn|info|debug)\([^\n]*(?:password|passwordHash|req\.body)/i);
  assert.doesNotMatch(source, /Math\.random\(\)|defaultPassword|["']123["']/);
  assert.doesNotMatch(service, /console\.(?:log|error|warn)|logger\./);
});
