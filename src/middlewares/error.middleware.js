import { bad } from "../utils/response.js";
import baseLogger from "../utils/logger.js";
import { isAppError } from "../utils/app-error.js";

const logger = baseLogger.child({ module: "GlobalErrorBoundary" });

export function isMalformedJsonError(error) {
  return (error instanceof SyntaxError || error?.name === "SyntaxError")
    && error?.status === 400
    && error?.type === "entity.parse.failed"
    && typeof error?.body === "string";
}

export function apiNotFound(req, res, next) {
  if (req.path === "/api" || req.path.startsWith("/api/")
    || req.path === "/webhook" || req.path.startsWith("/webhook/")) {
    return bad(res, "Not found", 404);
  }
  return next();
}

/**
 * Render any thrown error as the standard error body.
 * AppError (4xx) -> its own message/status; everything else -> logged generic 500.
 */
export function sendError(req, res, error) {
  if (isMalformedJsonError(error)) {
    return bad(res, "Invalid JSON body", 400);
  }
  if (isAppError(error) && error.status < 500) {
    return bad(res, error.message, error.status, error.details ?? null);
  }

  logger.error({
    err: error,
    errorType: error?.name || "Error",
    errorCode: typeof error?.code === "string" ? error.code : undefined,
    method: req?.method,
    path: req?.originalUrl,
    userId: req?.user?.id,
  }, "Unhandled application error");
  if (isAppError(error) && error.expose) {
    return bad(res, error.message, error.status, error.details ?? null);
  }
  return bad(res, "Internal server error", 500);
}

export function globalErrorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  return sendError(req, res, error);
}
