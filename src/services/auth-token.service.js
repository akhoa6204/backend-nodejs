import crypto from "crypto";
import jwt from "jsonwebtoken";
import { scopeForRole } from "../constants/permissions.js";
import { canonicalUserRole } from "../validators/auth.validator.js";

const DEFAULT_VALID_DURATION = 604800;
const DEFAULT_REFRESHABLE_DURATION = 604800;
const DEFAULT_ISSUER = "anhkhoa.com";

const positiveSeconds = (value, fallback, name) => {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
};

export function getJwtConfig(env = process.env) {
  if (!env.JWT_SECRET) throw new Error("JWT_SECRET is not set");
  return {
    secret: env.JWT_SECRET,
    issuer: env.JWT_ISSUER || DEFAULT_ISSUER,
    validDuration: positiveSeconds(
      env.JWT_VALID_DURATION,
      DEFAULT_VALID_DURATION,
      "JWT_VALID_DURATION",
    ),
    refreshableDuration: positiveSeconds(
      env.JWT_REFRESHABLE_DURATION,
      DEFAULT_REFRESHABLE_DURATION,
      "JWT_REFRESHABLE_DURATION",
    ),
  };
}

export function getUserRoles(user) {
  const roleName = canonicalUserRole(user);
  if (!roleName) throw new Error("INVALID_USER_ROLE_STATE");
  const role = roleName === "USER"
    ? "CUSTOMER"
    : roleName === "RECEPTIONIST" ? "RECEPTION" : roleName;
  return { role, roleName };
}

export function createAccessToken(user, env = process.env) {
  const config = getJwtConfig(env);
  const { role, roleName } = getUserRoles(user);
  return jwt.sign(
    { role, roleName, email: user.email, scope: scopeForRole(roleName) },
    config.secret,
    {
      algorithm: "HS256",
      subject: String(user.id),
      issuer: config.issuer,
      jwtid: crypto.randomUUID(),
      expiresIn: config.validDuration,
    },
  );
}

function requireClaims(payload) {
  for (const claim of ["sub", "iss", "iat", "exp", "jti", "scope"]) {
    if (payload[claim] === undefined) {
      throw new jwt.JsonWebTokenError("Missing required token claim");
    }
  }
}

export function verifyAccessToken(token, env = process.env) {
  const config = getJwtConfig(env);
  const payload = jwt.verify(token, config.secret, {
    algorithms: ["HS256"],
    issuer: config.issuer,
  });
  requireClaims(payload);
  return payload;
}

export function verifyRefreshableToken(token, env = process.env) {
  const config = getJwtConfig(env);
  const payload = jwt.verify(token, config.secret, {
    algorithms: ["HS256"],
    issuer: config.issuer,
    ignoreExpiration: true,
  });
  requireClaims(payload);
  const refreshableUntil = payload.iat + config.refreshableDuration;
  if (refreshableUntil <= Math.floor(Date.now() / 1000)) {
    throw new jwt.TokenExpiredError(
      "Refresh window expired",
      new Date(refreshableUntil * 1000),
    );
  }
  return payload;
}
