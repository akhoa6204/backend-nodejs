import assert from "node:assert/strict";
import test from "node:test";

import {
  buildOffsetMeta,
  parsePageLimit,
  parsePageLimitQuery,
} from "../src/utils/pagination.js";

test("legacy request pagination keeps clamp and parseInt behavior", () => {
  assert.deepEqual(parsePageLimit({ query: {} }, { defaultLimit: 10 }), {
    page: 1, limit: 10, skip: 0,
  });
  assert.deepEqual(parsePageLimit(
    { query: { page: "0", limit: "999" } },
    { defaultLimit: 10, maxLimit: 100 },
  ), { page: 1, limit: 100, skip: 0 });
  assert.deepEqual(parsePageLimit(
    { query: { page: "3x", limit: "4x" } },
    { defaultLimit: 10 },
  ), { page: 3, limit: 4, skip: 8 });
});

test("pure strict pagination returns defaults and one-based skip", () => {
  assert.deepEqual(parsePageLimitQuery({}, { defaultLimit: 50 }), {
    page: 1, limit: 50, skip: 0,
  });
  assert.deepEqual(parsePageLimitQuery(
    { page: "3", limit: "5" },
    { defaultLimit: 50 },
  ), { page: 3, limit: 5, skip: 10 });
});

test("pure strict pagination rejects malformed, zero, negative and excessive values", () => {
  for (const query of [
    { page: "abc" }, { page: "0" }, { page: "-1" }, { page: "1.5" },
    { limit: "abc" }, { limit: "0" }, { limit: "-1" }, { limit: "101" },
  ]) assert.throws(() => parsePageLimitQuery(query, { maxLimit: 100 }), TypeError);

  assert.throws(() => parsePageLimitQuery({ page: 2 }), TypeError);
  assert.deepEqual(parsePageLimitQuery(
    { page: 2, limit: 5 },
    { allowNumber: true },
  ), { page: 2, limit: 5, skip: 5 });
});

test("shared pagination supports the Shift zero-based coercion contract", () => {
  const options = {
    defaultPage: 0,
    defaultLimit: 20,
    maxLimit: 100,
    pageBase: 0,
    coerceNumber: true,
  };
  assert.deepEqual(parsePageLimitQuery({}, options), {
    page: 0, limit: 20, skip: 0,
  });
  assert.deepEqual(parsePageLimitQuery({ page: "2", limit: "5" }, options), {
    page: 2, limit: 5, skip: 10,
  });
  assert.deepEqual(parsePageLimitQuery({ page: " 1 ", limit: "1e1" }, options), {
    page: 1, limit: 10, skip: 10,
  });
  for (const query of [
    { page: -1 }, { page: "1.5" }, { limit: 0 }, { limit: 101 },
  ]) assert.throws(() => parsePageLimitQuery(query, options), TypeError);
});

test("strict pagination delegates feature-specific error identity and max semantics", () => {
  const createError = ({ field, reason }) => Object.assign(
    new Error(`${field}:${reason}`),
    { code: `INVALID_${field.toUpperCase()}` },
  );
  assert.throws(
    () => parsePageLimitQuery({ page: "x" }, { createError }),
    { code: "INVALID_PAGE", message: "page:INVALID_POSITIVE_INTEGER" },
  );
  assert.throws(
    () => parsePageLimitQuery({ limit: "101" }, { maxLimit: 100, createError }),
    { code: "INVALID_LIMIT", message: "limit:MAX_EXCEEDED" },
  );
});

test("offset metadata preserves one-based and explicit zero-based page behavior", () => {
  assert.deepEqual(buildOffsetMeta({ page: 1, limit: 10, total: 0 }), {
    page: 1, limit: 10, total: 0, totalPages: 0, hasPrev: false, hasNext: false,
  });
  assert.deepEqual(buildOffsetMeta({ page: 1, limit: 20, total: 45, pageBase: 0 }), {
    page: 1, limit: 20, total: 45, totalPages: 3, hasPrev: true, hasNext: true,
  });
});
