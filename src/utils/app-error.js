/**
 * Single application error type. Services throw it; the global error
 * middleware turns it into the standard `{ success: false, message }` body.
 *
 *   throw new AppError("BOOKING_NOT_FOUND", "Booking not found", 404);
 */
export class AppError extends Error {
  constructor(code, message, status = 400, { details, cause, expose } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    // 5xx messages are hidden from clients unless explicitly exposed.
    this.expose = expose ?? status < 500;
    if (details !== undefined) this.details = details;
  }
}

export const badRequest = (code, message, options) => new AppError(code, message, 400, options);
export const unauthorized = (code, message, options) => new AppError(code, message, 401, options);
export const forbidden = (code, message, options) => new AppError(code, message, 403, options);
export const notFound = (code, message, options) => new AppError(code, message, 404, options);
export const conflict = (code, message, options) => new AppError(code, message, 409, options);

export const isAppError = (error) => error instanceof AppError;
