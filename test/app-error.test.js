import assert from "node:assert/strict";
import test from "node:test";
import { AppError, notFound } from "../src/utils/app-error.js";
import { globalErrorHandler } from "../src/middlewares/error.middleware.js";

function fakeResponse() {
  return {
    headersSent: false,
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test("AppError carries code, status and optional details", () => {
  const error = new AppError("ROOM_TAKEN", "Room is taken", 409, { details: { roomId: 1 } });
  assert.equal(error.code, "ROOM_TAKEN");
  assert.equal(error.status, 409);
  assert.deepEqual(error.details, { roomId: 1 });
  assert.equal(notFound("X", "missing").status, 404);
});

test("global error handler renders client AppErrors with the standard body", () => {
  const res = fakeResponse();
  globalErrorHandler(notFound("BOOKING_NOT_FOUND", "Booking not found"), { method: "GET", originalUrl: "/x" }, res, () => {});
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { success: false, message: "Booking not found" });
});

test("global error handler hides server-side AppError messages", () => {
  const res = fakeResponse();
  globalErrorHandler(new AppError("DB_DOWN", "secret detail", 500), { method: "GET", originalUrl: "/x" }, res, () => {});
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { success: false, message: "Internal server error" });
});
