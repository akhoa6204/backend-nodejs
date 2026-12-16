import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { swaggerSpec } from "../src/docs/swagger.js";
import {
  createAccessToken,
  getUserRoles,
  verifyAccessToken,
  verifyRefreshableToken,
} from "../src/services/auth-token.service.js";
import { isEmail, isPhone, parseOptionalDob } from "../src/validators/auth.validator.js";
import { createPasswordResetToken } from "../src/services/auth.service.js";

const originalEnv = { ...process.env };

test.beforeEach(() => {
  process.env.JWT_SECRET = "authentication-test-secret";
  process.env.JWT_ISSUER = "anhkhoa.com";
  process.env.JWT_VALID_DURATION = "60";
  process.env.JWT_REFRESHABLE_DURATION = "120";
});

test.after(() => {
  process.env = originalEnv;
});

test("registration validators match required authentication rules", () => {
  assert.equal(isEmail("guest@example.com"), true);
  assert.equal(isEmail("invalid"), false);
  assert.equal(isPhone("0123456789"), true);
  assert.equal(isPhone("123"), false);
  assert.equal(parseOptionalDob(undefined), null);

  const adult = new Date();
  adult.setUTCFullYear(adult.getUTCFullYear() - 18);
  adult.setUTCDate(adult.getUTCDate() - 1);
  assert.ok(parseOptionalDob(adult.toISOString().slice(0, 10)).value);

  const minor = new Date();
  minor.setUTCFullYear(minor.getUTCFullYear() - 17);
  assert.ok(parseOptionalDob(minor.toISOString().slice(0, 10)).error);
});

test("JWT contains Java lifecycle claims and preserves legacy role", () => {
  const token = createAccessToken({
    id: 42,
    email: "guest@example.com",
    type: "CUSTOMER",
    staff: null,
  });
  const payload = verifyAccessToken(token);
  assert.equal(payload.sub, "42");
  assert.equal(payload.iss, "anhkhoa.com");
  assert.equal(payload.role, "CUSTOMER");
  assert.equal(payload.roleName, "USER");
  assert.equal(payload.email, "guest@example.com");
  assert.ok(payload.iat);
  assert.ok(payload.exp);
  assert.ok(payload.jti);
  assert.ok(payload.scope);
});

test("staff roles retain Node role and expose future Java role name", () => {
  assert.deepEqual(
    getUserRoles({ type: "STAFF", staff: { position: "RECEPTION", isAdmin: false } }),
    { role: "RECEPTION", roleName: "RECEPTIONIST" },
  );
});

test("verification rejects invalid signatures and missing required claims", () => {
  const wrongSignature = jwt.sign({ scope: "USER" }, "wrong-secret", {
    subject: "1",
    issuer: "anhkhoa.com",
    jwtid: "wrong",
    expiresIn: 60,
  });
  assert.throws(() => verifyAccessToken(wrongSignature));

  const missingScope = jwt.sign({}, process.env.JWT_SECRET, {
    subject: "1",
    issuer: "anhkhoa.com",
    jwtid: "missing-scope",
    expiresIn: 60,
  });
  assert.throws(() => verifyAccessToken(missingScope));
});

test("expired access token remains refreshable only inside refresh window", () => {
  const now = Math.floor(Date.now() / 1000);
  const withinWindow = jwt.sign(
    { iat: now - 90, exp: now - 30, scope: "USER", role: "CUSTOMER" },
    process.env.JWT_SECRET,
    { subject: "1", issuer: "anhkhoa.com", jwtid: "within" },
  );
  assert.equal(verifyRefreshableToken(withinWindow).jti, "within");

  const outsideWindow = jwt.sign(
    { iat: now - 121, exp: now - 61, scope: "USER", role: "CUSTOMER" },
    process.env.JWT_SECRET,
    { subject: "1", issuer: "anhkhoa.com", jwtid: "outside" },
  );
  assert.throws(() => verifyRefreshableToken(outsideWindow));
});

test("password-reset codes are six numeric digits", () => {
  for (let index = 0; index < 20; index += 1) {
    assert.match(createPasswordResetToken(), /^\d{6}$/);
  }
});

test("OpenAPI documents every authentication route and bearer scheme", () => {
  const expected = [
    "/api/auth/register",
    "/api/auth/login",
    "/api/auth/introspect",
    "/api/auth/logout",
    "/api/auth/refresh",
    "/api/auth/password-reset-requests",
    "/api/auth/password-resets",
  ];
  for (const path of expected) {
    assert.ok(swaggerSpec.paths[path]?.post, `missing Swagger path ${path}`);
    assert.ok(swaggerSpec.paths[path].post.requestBody);
    assert.ok(swaggerSpec.paths[path].post.responses);
  }
  assert.equal(swaggerSpec.paths["/api/auth/password/reset-request"], undefined);
  assert.equal(swaggerSpec.paths["/api/auth/password/reset"], undefined);
  assert.deepEqual(swaggerSpec.components.securitySchemes.bearerAuth, {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
    description: "Access JWT. Each authenticated request also requires a current active User and derives authorization from the persisted canonical role.",
  });
});

test("Swagger JSON and UI are mounted without breaking Express", () => {
  const routerStack = app.router?.stack ?? app._router?.stack ?? [];
  const mountedPaths = routerStack
    .map((layer) => layer.route?.path)
    .filter(Boolean);
  assert.ok(mountedPaths.includes("/api-docs.json"));
  assert.ok(
    routerStack.some(
      (layer) => layer.name === "swaggerInitFn" || layer.regexp?.test("/api-docs/"),
    ),
  );
});
