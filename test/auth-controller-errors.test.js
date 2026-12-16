import assert from "node:assert/strict";
import test from "node:test";
import bcrypt from "bcryptjs";

import { login, refresh } from "../src/controllers/auth.controller.js";
import { prisma } from "../src/config/prisma.js";
import { createAccessToken } from "../src/services/auth-token.service.js";

const originalEnv = { ...process.env };
const original = {};

function response() {
  const state = {};
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

async function invoke(handler, body) {
  const res = response();
  await handler({ body }, res);
  return res.state;
}

test.beforeEach(() => {
  process.env.JWT_SECRET = "phase-17-2-auth-test-secret";
  process.env.JWT_ISSUER = "anhkhoa.com";
  process.env.JWT_VALID_DURATION = "60";
  process.env.JWT_REFRESHABLE_DURATION = "120";
  original.findUnique = prisma.user.findUnique;
  original.transaction = prisma.$transaction;
});

test.afterEach(() => {
  prisma.user.findUnique = original.findUnique;
  prisma.$transaction = original.transaction;
});

test.after(() => { process.env = originalEnv; });

test("login validates malformed input and preserves distinct missing-user behavior", async () => {
  for (const body of [{}, { email: "invalid", password: "password" }, { email: "a@example.com" }]) {
    const result = await invoke(login, body);
    assert.equal(result.status, 400);
  }

  prisma.user.findUnique = async () => null;
  const missing = await invoke(login, { email: "missing@example.com", password: "password" });
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.body, { success: false, message: "User not found" });

  const passwordHash = await bcrypt.hash("correct-password", 4);
  prisma.user.findUnique = async () => ({
    id: 1, email: "user@example.com", fullName: "User", phone: null,
    passwordHash, isActive: true, type: "CUSTOMER", staff: null,
  });
  const wrong = await invoke(login, { email: "user@example.com", password: "wrong-password" });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, { success: false, message: "Unauthenticated" });
  prisma.user.findUnique = async () => ({
    id: 1, email: "user@example.com", fullName: "User", phone: null,
    passwordHash, isActive: false, type: "CUSTOMER", staff: null,
  });
  assert.equal((await invoke(login, { email: "user@example.com", password: "correct-password" })).status, 401);
});

test("unexpected login persistence failures are generic 500 responses", async () => {
  prisma.user.findUnique = async () => { throw new Error("sensitive database failure"); };
  const result = await invoke(login, { email: "user@example.com", password: "password" });
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, { success: false, message: "Internal server error" });
});

test("refresh keeps authentication failures at 401 and unexpected failures at 500", async () => {
  assert.equal((await invoke(refresh, { token: "not-a-token" })).status, 401);

  const token = createAccessToken({
    id: 9, email: "user@example.com", type: "CUSTOMER", staff: null,
  });
  prisma.$transaction = async () => { throw new Error("unexpected persistence failure"); };
  const result = await invoke(refresh, { token });
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, { success: false, message: "Internal server error" });
});
