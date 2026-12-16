import { sendError } from "../middlewares/error.middleware.js";
import { isAppError } from "./app-error.js";
import { bad } from "./response.js";

/**
 * Wrap a controller so it never needs its own try/catch:
 *
 *   export const list = asyncHandler(async (req, res) => {
 *     const data = await amenityService.list(req.query);
 *     return success(res, data);
 *   });
 *
 * Thrown AppErrors become their 4xx response; anything else becomes a logged 500.
 *
 * `mapError(error, req) -> { status, message }` lets a feature translate its own
 * domain errors (e.g. mapBookingCreationError). Mapped 5xx are logged and
 * answered with the generic 500 body.
 */
export function asyncHandler(fn, { mapError, name } = {}) {
  const wrapped = async function (req, res, next) {
    try {
      return await fn(req, res, next);
    } catch (error) {
      if (res.headersSent) return next?.(error);
      if (mapError && !isAppError(error)) {
        const mapped = mapError(error, req);
        if (mapped && mapped.status < 500) return bad(res, mapped.message, mapped.status);
      }
      return sendError(req, res, error);
    }
  };
  Object.defineProperty(wrapped, "name", { value: name || fn.name || "asyncHandler" });
  return wrapped;
}
