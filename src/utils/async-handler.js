import { sendError } from "../middlewares/error.middleware.js";

/**
 * Wrap a controller so it never needs its own try/catch:
 *
 *   export const list = asyncHandler(async (req, res) => {
 *     const data = await amenityService.list(req.query);
 *     return success(res, data);
 *   });
 *
 * Thrown AppErrors become their 4xx response; anything else becomes a logged 500.
 */
export function asyncHandler(fn) {
  const wrapped = async function (req, res, next) {
    try {
      return await fn(req, res, next);
    } catch (error) {
      if (res.headersSent) return next?.(error);
      return sendError(req, res, error);
    }
  };
  Object.defineProperty(wrapped, "name", { value: fn.name || "asyncHandler" });
  return wrapped;
}
