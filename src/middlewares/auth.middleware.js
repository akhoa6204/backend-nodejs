import { prisma } from "../config/prisma.js";
import { verifyAccessToken } from "../services/auth-token.service.js";
import { normalizeRole, permissionsForRole, scopeForRole } from "../constants/permissions.js";
import { loadCurrentAuthUser } from "../services/auth.service.js";
import { canonicalUserRole } from "../validators/auth.validator.js";
import { bad } from "../utils/response.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({
  module: "AuthMiddleware",
});

export function auth(required = false) {
  return async (req, res, next) => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;

    if (!token) {
      if (required) {
        return bad(res, "Unauthenticated", 401);
      }

      req.user = null;
      return next();
    }

    try {
      const payload = verifyAccessToken(token);

      const numericId = Number(payload.sub);
      if (!Number.isSafeInteger(numericId) || numericId <= 0) {
        return bad(res, "Unauthenticated", 401);
      }

      const [revoked, currentUser] = await Promise.all([
        prisma.invalidatedToken.findUnique({
          where: { id: payload.jti },
          select: { id: true },
        }),
        loadCurrentAuthUser(prisma, numericId),
      ]);

      if (revoked) {
        return bad(res, "Unauthenticated", 401);
      }

      const roleName = canonicalUserRole(currentUser);
      if (!currentUser?.isActive || !roleName) {
        return bad(res, "Unauthenticated", 401);
      }

      req.user = {
        id: numericId,
        role: roleName === "USER"
          ? "CUSTOMER"
          : roleName === "RECEPTIONIST" ? "RECEPTION" : roleName,
        roleName,
        email: currentUser.email,
        permissions: permissionsForRole(roleName),
        scope: scopeForRole(roleName),
        jti: payload.jti,
      };

      return next();
    } catch (error) {
      /*
       * Không log token.
       *
       * Token hết hạn / signature sai / malformed token là tình huống
       * auth thất bại bình thường, không nhất thiết phải logger.error().
       *
       * Nếu muốn debug ở local có thể dùng logger.debug().
       */
      logger.debug(
        {
          err: error,
          path: req.originalUrl,
          method: req.method,
        },
        "Authentication rejected",
      );

      return bad(res, "Unauthenticated", 401);
    }
  };
}

export function requireRole(role) {
  const middleware = (req, res, next) => {
    if (!req.user) {
      return bad(res, "Unauthorized", 401);
    }

    if (
      normalizeRole(req.user.roleName || req.user.role) !== normalizeRole(role)
    ) {
      return bad(res, "You do not have permission", 403);
    }

    return next();
  };

  middleware.requiredRoles = [normalizeRole(role)];

  return middleware;
}

export function requireRoles(roles) {
  const middleware = (req, res, next) => {
    if (!req.user) {
      return bad(res, "Unauthorized", 401);
    }

    const currentRole = normalizeRole(req.user.roleName || req.user.role);

    if (!roles.some((role) => normalizeRole(role) === currentRole)) {
      return bad(res, "You do not have permission", 403);
    }

    return next();
  };

  middleware.requiredRoles = roles.map(normalizeRole);

  return middleware;
}

export function notRequireRole(role) {
  return (req, res, next) => {
    if (!req.user) {
      return bad(res, "Unauthorized", 401);
    }

    if (
      normalizeRole(req.user.roleName || req.user.role) === normalizeRole(role)
    ) {
      return bad(res, "You do not have permission", 403);
    }

    return next();
  };
}

export function notRequireRoles(roles) {
  return (req, res, next) => {
    if (!req.user) {
      return bad(res, "Unauthorized", 401);
    }

    const currentRole = normalizeRole(req.user.roleName || req.user.role);

    if (roles.some((role) => normalizeRole(role) === currentRole)) {
      return bad(res, "You do not have permission", 403);
    }

    return next();
  };
}

export function requirePermission(permission) {
  const middleware = (req, res, next) => {
    if (!req.user) {
      return bad(res, "Unauthorized", 401);
    }

    const effectivePermissions = permissionsForRole(
      req.user.roleName || req.user.role,
    );

    if (!effectivePermissions.includes(permission)) {
      return bad(res, "You do not have permission", 403);
    }

    return next();
  };

  middleware.requiredPermission = permission;

  return middleware;
}

export function requireAnyPermission(permissions) {
  const middleware = (req, res, next) => {
    if (!req.user) {
      return bad(res, "Unauthorized", 401);
    }

    const effectivePermissions = permissionsForRole(
      req.user.roleName || req.user.role,
    );

    if (
      !permissions.some((permission) =>
        effectivePermissions.includes(permission),
      )
    ) {
      return bad(res, "You do not have permission", 403);
    }

    return next();
  };

  middleware.requiredAnyPermission = [...permissions];

  return middleware;
}
