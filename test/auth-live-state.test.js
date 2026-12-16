import assert from "node:assert/strict";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import { auth } from "../src/middlewares/auth.middleware.js";
import { createAccessToken, verifyAccessToken } from "../src/services/auth-token.service.js";
import { introspect, refresh } from "../src/controllers/auth.controller.js";

const originalEnv = { ...process.env };
const original = {};

const customer = (overrides = {}) => ({
  id: 10,
  email: "customer@example.invalid",
  isActive: true,
  type: "CUSTOMER",
  staff: null,
  ...overrides,
});

const staff = (position, isAdmin = false, overrides = {}) => ({
  id: 10,
  email: "staff@example.invalid",
  isActive: true,
  type: "STAFF",
  staff: { position, isAdmin },
  ...overrides,
});

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

async function authenticate(token) {
  const req = { headers: { authorization: `Bearer ${token}` }, originalUrl: "/test", method: "GET" };
  const res = response();
  let nextCalled = false;
  await auth(true)(req, res, () => { nextCalled = true; });
  return { req, res: res.state, nextCalled };
}

test.beforeEach(() => {
  process.env.JWT_SECRET = "phase-11-4-live-state-test-secret";
  process.env.JWT_ISSUER = "anhkhoa.com";
  process.env.JWT_VALID_DURATION = "300";
  process.env.JWT_REFRESHABLE_DURATION = "600";
  original.revoked = prisma.invalidatedToken.findUnique;
  original.userFind = prisma.user.findUnique;
  original.transaction = prisma.$transaction;
  prisma.invalidatedToken.findUnique = async () => null;
});

test.afterEach(() => {
  prisma.invalidatedToken.findUnique = original.revoked;
  prisma.user.findUnique = original.userFind;
  prisma.$transaction = original.transaction;
});

test.after(() => { process.env = originalEnv; });

test("active current User state is required for every authenticated HTTP request", async () => {
  const token = createAccessToken(customer());
  prisma.user.findUnique = async () => customer();
  let result = await authenticate(token);
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.user.roleName, "USER");

  prisma.user.findUnique = async () => customer({ isActive: false });
  result = await authenticate(token);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.status, 401);

  prisma.user.findUnique = async () => null;
  result = await authenticate(token);
  assert.equal(result.res.status, 401);
});

test("introspection rejects inactive current users", async () => {
  const token = createAccessToken(customer());
  const invoke = async () => {
    const res = response();
    await introspect({ body: { token } }, res);
    return res.state.body.data.valid;
  };
  prisma.user.findUnique = async () => customer();
  assert.equal(await invoke(), true);
  prisma.user.findUnique = async () => customer({ isActive: false });
  assert.equal(await invoke(), false);
});

test("old JWT uses current demoted and promoted role permissions", async () => {
  const oldAdminToken = createAccessToken(staff("MANAGER", true));
  prisma.user.findUnique = async () => staff("HOUSEKEEPING", false);
  let result = await authenticate(oldAdminToken);
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.user.roleName, "HOUSEKEEPING");
  assert.equal(result.req.user.permissions.includes("USER_UPDATE"), false);

  const oldReceptionToken = createAccessToken(staff("RECEPTION", false));
  prisma.user.findUnique = async () => staff("MANAGER", true);
  result = await authenticate(oldReceptionToken);
  assert.equal(result.req.user.roleName, "ADMIN");
  assert.equal(result.req.user.permissions.includes("USER_UPDATE"), true);
});

test("authenticated HTTP requests reject unrepresentable current Staff roles", async () => {
  const token = createAccessToken(staff("MANAGER", false));
  for (const currentUser of [
    { ...staff("MANAGER", false), staff: null },
    staff("UNKNOWN", false),
  ]) {
    prisma.user.findUnique = async () => currentUser;
    const result = await authenticate(token);
    assert.equal(result.nextCalled, false);
    assert.equal(result.res.status, 401);
  }
});

test("refresh rejects inactive users and issues current role for active users", async () => {
  const token = createAccessToken(staff("RECEPTION", false));
  const invoke = async () => {
    const res = response();
    await refresh({ body: { token } }, res);
    return res.state;
  };

  prisma.$transaction = async (work) => work({
    invalidatedToken: { findUnique: async () => null, create: async () => ({}) },
    user: { findUnique: async () => staff("RECEPTION", false, { isActive: false }) },
  });
  assert.equal((await invoke()).status, 401);

  prisma.$transaction = async (work) => work({
    invalidatedToken: { findUnique: async () => null, create: async () => ({}) },
    user: { findUnique: async () => staff("HOUSEKEEPING", false) },
  });
  const result = await invoke();
  assert.equal(result.status, 200);
  assert.equal(verifyAccessToken(result.body.data.token).roleName, "HOUSEKEEPING");
});
