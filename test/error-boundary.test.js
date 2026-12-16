import assert from "node:assert/strict";
import test from "node:test";

import {
  apiNotFound,
  globalErrorHandler,
  isMalformedJsonError,
} from "../src/middlewares/error.middleware.js";

function response({ headersSent = false } = {}) {
  const state = { headersSent };
  return {
    get headersSent() { return state.headersSent; },
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
}

test("malformed JSON is recognized narrowly and returned as centralized JSON 400", () => {
  const error = Object.assign(new SyntaxError("Unexpected token"), {
    status: 400,
    type: "entity.parse.failed",
    body: "{bad",
  });
  assert.equal(isMalformedJsonError(error), true);
  assert.equal(isMalformedJsonError(new SyntaxError("ordinary syntax error")), false);

  const res = response();
  globalErrorHandler(error, { method: "POST", originalUrl: "/api/auth/login" }, res, () => {});
  assert.deepEqual(res.state.body, { success: false, message: "Invalid JSON body" });
  assert.equal(res.state.status, 400);
  assert.doesNotMatch(JSON.stringify(res.state.body), /SyntaxError|Unexpected token|\/Users\//);
});

test("unknown API and provider routes return JSON 404 while non-API paths fall through", () => {
  for (const path of ["/api/unknown", "/webhook/unknown"]) {
    const res = response();
    let nextCalled = false;
    apiNotFound({ path }, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.state.status, 404);
    assert.deepEqual(res.state.body, { success: false, message: "Not found" });
  }
  let nextCalled = false;
  apiNotFound({ path: "/unrelated" }, response(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test("unexpected errors return generic JSON 500 and never expose internals", () => {
  const res = response();
  globalErrorHandler(
    new Error("database secret at /private/internal.js"),
    { method: "GET", originalUrl: "/api/unknown" },
    res,
    () => {},
  );
  assert.equal(res.state.status, 500);
  assert.deepEqual(res.state.body, { success: false, message: "Internal server error" });
  assert.doesNotMatch(JSON.stringify(res.state.body), /database|secret|private|stack/i);
});

test("an already-started response delegates to Express without a second write", () => {
  const res = response({ headersSent: true });
  const error = new Error("late failure");
  let delegated;
  globalErrorHandler(error, { method: "GET", originalUrl: "/api/test" }, res, (value) => {
    delegated = value;
  });
  assert.strictEqual(delegated, error);
  assert.equal(res.state.status, undefined);
});
