import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import bcrypt from "bcryptjs";

import { prisma } from "../src/config/prisma.js";
import {
  changePassword,
  me,
  updateAccount,
} from "../src/controllers/auth.controller.js";
import { authRouter, meRouter } from "../src/routes/auth.routes.js";
import { presentUser, SAFE_USER_SELECT } from "../src/presenters/auth.presenter.js";
import { canonicalUserRole, parseDateOnly } from "../src/validators/auth.validator.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const customer = {
  id: 7,
  fullName: "Customer",
  email: "customer@example.com",
  phone: "0900000000",
  dob: new Date("2000-02-29T00:00:00.000Z"),
  isActive: true,
  type: "CUSTOMER",
  staff: null,
};

const staff = (position, isAdmin = false) => ({
  ...customer,
  type: "STAFF",
  staff: { position, isAdmin },
});

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

async function invoke(handler, body = {}, user = { id: 7 }) {
  const res = response();
  await handler({ body, user }, res);
  return res.state;
}

function routeHandler(router, method, path) {
  const route = router.stack.find(
    (layer) => layer.route?.path === path && layer.route.methods[method],
  );
  return route?.route.stack.at(-1)?.handle;
}

const original = {};
test.beforeEach(() => {
  original.findUnique = prisma.user.findUnique;
  original.update = prisma.user.update;
});
test.afterEach(() => {
  prisma.user.findUnique = original.findUnique;
  prisma.user.update = original.update;
});

test("canonical role derivation covers every role with ADMIN precedence", () => {
  assert.equal(canonicalUserRole(customer), "USER");
  assert.equal(canonicalUserRole(staff("RECEPTION")), "RECEPTIONIST");
  assert.equal(canonicalUserRole(staff("HOUSEKEEPING")), "HOUSEKEEPING");
  assert.equal(canonicalUserRole(staff("MANAGER")), "MANAGER");
  assert.equal(canonicalUserRole(staff("MANAGER", true)), "ADMIN");
  assert.equal(canonicalUserRole({ ...customer, type: "STAFF", staff: null }), null);
  assert.equal(canonicalUserRole(staff("INVALID")), null);
});

test("safe presenter exposes canonical date-only profile and no persistence internals", () => {
  assert.deepEqual(presentUser(customer), {
    id: 7,
    fullName: "Customer",
    email: "customer@example.com",
    phone: "0900000000",
    dob: "2000-02-29",
    roleName: "USER",
    active: true,
  });
  for (const field of ["passwordHash", "type", "staff", "isAdmin", "position"])
    assert.equal(Object.hasOwn(presentUser(customer), field), false);
});

test("date-only parser accepts real boundaries without timezone drift", () => {
  for (const value of ["2000-02-29", "2026-04-30", "2026-12-31"])
    assert.equal(parseDateOnly(value)?.toISOString().slice(0, 10), value);
  for (const value of ["1900-02-29", "2026-02-30", "2026-04-31", "2026-13-01", "2026-00-01", "1/2/2026", null])
    assert.equal(parseDateOnly(value), null);
});

test("GET profile uses authenticated identity and the shared safe presenter", async () => {
  let query;
  prisma.user.findUnique = async (args) => { query = args; return staff("RECEPTION"); };
  const result = await invoke(me);
  assert.equal(result.status, 200);
  assert.equal(result.body.data.roleName, "RECEPTIONIST");
  assert.deepEqual(query, { where: { id: 7 }, select: SAFE_USER_SELECT });
});

test("GET profile presents CUSTOMER and every Staff role canonically", async () => {
  const cases = [
    [customer, "USER"],
    [staff("RECEPTION"), "RECEPTIONIST"],
    [staff("HOUSEKEEPING"), "HOUSEKEEPING"],
    [staff("MANAGER"), "MANAGER"],
    [staff("MANAGER", true), "ADMIN"],
  ];
  for (const [record, roleName] of cases) {
    prisma.user.findUnique = async () => record;
    assert.equal((await invoke(me)).body.data.roleName, roleName);
  }
});

test("profile PATCH supports all canonical fields and preserves omitted fields", async () => {
  let updateArgs;
  prisma.user.findUnique = async ({ where }) => where.email ? null : customer;
  prisma.user.update = async (args) => {
    updateArgs = args;
    return { ...customer, ...args.data };
  };
  const result = await invoke(updateAccount, {
    fullName: "  Updated Name  ",
    email: "updated@example.com",
    phone: "0911111111",
    dob: "2001-04-30",
  });
  assert.equal(result.status, 200);
  assert.deepEqual(updateArgs.where, { id: 7 });
  assert.equal(updateArgs.data.fullName, "Updated Name");
  assert.equal(updateArgs.data.email, "updated@example.com");
  assert.equal(updateArgs.data.phone, "0911111111");
  assert.equal(updateArgs.data.dob.toISOString().slice(0, 10), "2001-04-30");
  assert.equal(updateArgs.data.isActive, undefined);
  assert.equal(updateArgs.data.type, undefined);
  assert.equal(result.body.data.roleName, "USER");
});

test("profile PATCH accepts each canonical field independently", async () => {
  const cases = [
    [{ fullName: "Updated" }, "fullName"],
    [{ email: "single@example.com" }, "email"],
    [{ phone: "0922222222" }, "phone"],
    [{ dob: "2004-02-29" }, "dob"],
  ];
  for (const [body, field] of cases) {
    let data;
    prisma.user.findUnique = async ({ where }) => where.email ? null : customer;
    prisma.user.update = async (args) => { data = args.data; return { ...customer, ...data }; };
    assert.equal((await invoke(updateAccount, body)).status, 200);
    assert.deepEqual(Object.keys(data), [field]);
  }
});

test("profile PATCH rejects empty, invalid, null, unknown, and privileged fields", async () => {
  prisma.user.findUnique = async () => customer;
  const cases = [
    [{}, 400], [{ fullName: "   " }, 400], [{ email: "bad" }, 400],
    [{ phone: "123" }, 400], [{ dob: "2026-02-30" }, 400],
    [{ dob: null }, 400], [{ phone: null }, 400], [{ email: null }, 400],
    [{ fullName: null }, 400], [{ role: "ADMIN" }, 400], [{ active: false }, 400],
    [{ password: "secret" }, 400], [{ userId: 9 }, 400],
  ];
  for (const [body, status] of cases)
    assert.equal((await invoke(updateAccount, body)).status, status);
});

test("profile email permits self and rejects another owner", async () => {
  prisma.user.update = async ({ data }) => ({ ...customer, ...data });
  prisma.user.findUnique = async ({ where }) => {
    if (where.id) return customer;
    return where.email === customer.email ? { id: 7 } : { id: 8 };
  };
  assert.equal((await invoke(updateAccount, { email: customer.email })).status, 200);
  assert.equal((await invoke(updateAccount, { email: "owned@example.com" })).status, 409);
});

test("profile email uniqueness race maps Prisma P2002 to conflict", async () => {
  prisma.user.findUnique = async ({ where }) => where.id ? customer : null;
  prisma.user.update = async () => { const error = new Error("unique"); error.code = "P2002"; throw error; };
  const result = await invoke(updateAccount, { email: "race@example.com" });
  assert.equal(result.status, 409);
  assert.equal(result.body.message, "Email already exists");
});

test("password change verifies current BCrypt password and writes only a hash", async () => {
  const oldHash = await bcrypt.hash("current-password", 4);
  let written;
  prisma.user.findUnique = async () => ({ id: 7, passwordHash: oldHash });
  prisma.user.update = async ({ data }) => { written = data.passwordHash; return { id: 7 }; };
  const result = await invoke(changePassword, {
    currentPassword: "current-password",
    newPassword: "new-password",
  });
  assert.equal(result.status, 200);
  assert.notEqual(written, "new-password");
  assert.equal(await bcrypt.compare("new-password", written), true);
  assert.equal(JSON.stringify(result.body).includes("new-password"), false);
});

test("password change rejects wrong, missing, blank, short, and unknown input", async () => {
  const oldHash = await bcrypt.hash("current-password", 4);
  prisma.user.findUnique = async () => ({ id: 7, passwordHash: oldHash });
  const bodies = [
    { currentPassword: "wrong-password", newPassword: "new-password" },
    { newPassword: "new-password" },
    { currentPassword: "current-password" },
    { currentPassword: " ", newPassword: "new-password" },
    { currentPassword: "current-password", newPassword: "short" },
    { currentPassword: "current-password", newPassword: "new-password", role: "ADMIN" },
    { password: "current-password", newPassword: "new-password" },
  ];
  for (const body of bodies)
    assert.equal((await invoke(changePassword, body)).status, 400);
});

test("canonical profile routes remain and auth aliases are absent", () => {
  assert.equal(typeof routeHandler(meRouter, "get", "/"), "function");
  assert.equal(typeof routeHandler(meRouter, "patch", "/"), "function");
  assert.equal(typeof routeHandler(meRouter, "patch", "/password"), "function");
  assert.equal(routeHandler(authRouter, "get", "/me"), undefined);
  assert.equal(routeHandler(authRouter, "patch", "/me"), undefined);
  assert.equal(routeHandler(authRouter, "patch", "/password"), undefined);
});

test("OpenAPI exposes canonical profile routes only", () => {
  assert.ok(swaggerSpec.paths["/api/me"].get);
  assert.ok(swaggerSpec.paths["/api/me"].patch);
  assert.ok(swaggerSpec.paths["/api/me/password"].patch);
  assert.equal(swaggerSpec.paths["/api/auth/me"], undefined);
  assert.equal(swaggerSpec.paths["/api/auth/password"], undefined);
  assert.deepEqual(swaggerSpec.components.schemas.ChangePasswordRequest.required, ["currentPassword", "newPassword"]);
  assert.equal(swaggerSpec.components.schemas.ChangePasswordRequest.properties.newPassword.minLength, 8);
});

test("profile controller uses centralized response helpers and does not log secrets", async () => {
  const source = await readFile(new URL("../src/controllers/auth.controller.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.doesNotMatch(source, /logger\.(?:error|info|warn|debug)\([^\n]*(?:currentPassword|newPassword|passwordHash)/);
});
