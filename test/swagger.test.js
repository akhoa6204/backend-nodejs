import test from "node:test";
import assert from "node:assert/strict";
import { swaggerSpec } from "../src/docs/swagger.js";
import { apiRouteMounts, webhookRouteMounts } from "../src/routes/index.js";

const mounts = [...webhookRouteMounts, ...apiRouteMounts];
const methods = ["get", "post", "put", "patch", "delete"];
const openApiPath = (path) => path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
const expressOperations = () => new Set(mounts.flatMap(([mount, router]) =>
  router.stack.flatMap((layer) => layer.route
    ? Object.keys(layer.route.methods).map((method) => `${method.toUpperCase()} ${openApiPath(`${mount}${layer.route.path === "/" ? "" : layer.route.path}`)}`)
    : []),
));
const documentedOperations = () => new Set(Object.entries(swaggerSpec.paths).flatMap(([path, item]) =>
  methods.filter((method) => item[method]).map((method) => `${method.toUpperCase()} ${path}`),
));

test("Swagger covers every mounted API/provider operation and no nonexistent route", () => {
  const actual = expressOperations();
  const documented = documentedOperations();
  const documentedApi = new Set([...documented].filter((item) => item.includes(" /api/") || item.includes(" /webhook/")));
  assert.ok(actual.size > 0);
  assert.deepEqual([...documentedApi].sort(), [...actual].sort());
  assert.ok(documented.has("GET /health"));
  assert.equal(actual.size, 184);
  assert.equal(documentedApi.size, 184);
  assert.equal(documented.size, 185);
  assert.equal(
    [...documented].filter((operation) => {
      const [method, path] = operation.split(" ");
      return swaggerSpec.paths[path]?.[method.toLowerCase()]?.deprecated === true;
    }).length,
    0,
  );
});

test("route aggregator preserves canonical mount order without duplicate mounts", () => {
  assert.deepEqual(webhookRouteMounts.map(([path]) => path), ["/webhook"]);
  assert.deepEqual(apiRouteMounts.map(([path]) => path), [
    "/api/auth", "/api/me", "/api/invoices", "/api/rooms", "/api/bookings",
    "/api/reviews", "/api/room-types", "/api/payments", "/api/settings", "/api/staff/rooms",
    "/api/staff/bookings", "/api/staff/room-types", "/api/staff/promotions",
    "/api/staff/payments", "/api/staff/refunds", "/api/staff/invoices",
    "/api/staff/housekeepings", "/api/staff/shifts", "/api/staff/employees",
    "/api/staff/extra-services", "/api/staff/reviews", "/api/staff/stats",
    "/api/staff/amenities", "/api/staff/settings", "/api/staff/maintenance", "/api/staff/guest-requests", "/api/staff/guests", "/api/staff/search", "/api/staff/cashier", "/api/staff/pricing", "/api/staff/audit-logs", "/api/staff/attendance", "/api/staff/reports", "/api/admin/room-types", "/api/admin/rooms",
    "/api/admin/promotions", "/api/admin/payments", "/api/admin/invoices",
    "/api/admin/settings",
  ]);
  assert.equal(new Set(mounts.map(([path]) => path)).size, mounts.length);
  assert.equal(mounts.some(([path]) => path === "/api/hotels"), false);
});

test("every templated path documents required positive integer parameters", () => {
  for (const [path, item] of Object.entries(swaggerSpec.paths)) {
    const names = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
    for (const method of methods) {
      if (!item[method]) continue;
      for (const name of names) {
        const parameter = [...(item.parameters || []), ...(item[method].parameters || [])]
          .find((entry) => entry.in === "path" && entry.name === name);
        assert.ok(parameter, `${method.toUpperCase()} ${path} lacks ${name}`);
        assert.equal(parameter.required, true);
        assert.equal(parameter.schema.type, "integer");
        assert.equal(parameter.schema.minimum, 1);
        assert.equal(parameter.example, 1);
      }
    }
  }
});

test("protected, public, and optional-auth security are represented", () => {
  for (const [path, item] of Object.entries(swaggerSpec.paths)) {
    for (const method of methods) {
      const operation = item[method];
      if (!operation) continue;
      if (path.startsWith("/api/admin/") || path.startsWith("/api/staff/"))
        assert.deepEqual(operation.security, [{ bearerAuth: [] }], `${method} ${path}`);
    }
  }
  for (const [method, path] of [["get", "/api/rooms"], ["get", "/api/room-types/{id}"], ["post", "/api/auth/login"]])
    assert.equal(swaggerSpec.paths[path][method].security, undefined);
  assert.deepEqual(swaggerSpec.paths["/webhook/sepay"].post.security, [
    { sepayWebhookSignature: [], sepayWebhookTimestamp: [] },
  ]);
  for (const [method, path] of [["post", "/api/rooms/quote"], ["post", "/api/bookings"], ["post", "/api/payments"]])
    assert.deepEqual(swaggerSpec.paths[path][method].security, [{}, { bearerAuth: [] }]);
});

test("key pagination defaults match controller behavior", () => {
  const parameter = (path, name) => swaggerSpec.paths[path].get.parameters.find((item) => item.name === name);
  assert.equal(parameter("/api/rooms", "limit").schema.default, 6);
  assert.equal(parameter("/api/admin/rooms", "limit").schema.default, 10);
  assert.equal(parameter("/api/room-types", "limit").schema.default, 10);
  assert.equal(parameter("/api/admin/promotions", "limit").schema.default, 10);
  assert.equal(parameter("/api/staff/extra-services", "limit").schema.default, 10);
  assert.equal(parameter("/api/room-types/{roomTypeId}/reviews", "limit").schema.default, 10);
  assert.equal(parameter("/api/staff/reviews", "limit").schema.default, 10);
  assert.equal(parameter("/api/bookings", "limit").schema.maximum, 50);
});

test("external enums and focused PATCH schemas stay aligned", () => {
  assert.deepEqual(swaggerSpec.components.schemas.DiscountType.enum, ["PERCENTAGE", "FIXED_AMOUNT"]);
  assert.deepEqual(swaggerSpec.components.schemas.DiscountScope.enum, ["ROOM", "SERVICE", "INVOICE"]);
  assert.deepEqual(swaggerSpec.components.schemas.PaymentStatus.enum, ["PENDING", "SUCCESS", "FAILED"]);
  assert.deepEqual(swaggerSpec.components.schemas.PaymentType.enum, ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT", "REFUND"]);
  assert.deepEqual(swaggerSpec.components.schemas.InvoiceStatus.enum, ["PENDING", "ACTIVE", "DONE", "CANCELLED"]);
  assert.deepEqual(swaggerSpec.components.schemas.RoomStatus.enum, ["VACANT_CLEAN", "VACANT_DIRTY", "OCCUPIED_CLEAN", "OCCUPIED_DIRTY", "OUT_OF_SERVICE"]);
  assert.deepEqual(swaggerSpec.components.schemas.PromotionPatchRequest.required, undefined);
  assert.deepEqual(Object.keys(swaggerSpec.components.schemas.RoomPatchRequest.properties).sort(), ["floor", "name", "roomTypeId"]);
  assert.deepEqual(Object.keys(swaggerSpec.components.schemas.RoomStatusRequest.properties), ["status"]);
  for (const field of ["id", "active", "quotaUsed"])
    assert.equal(swaggerSpec.components.schemas.PromotionPatchRequest.properties[field], undefined);
});

test("Booking OpenAPI exposes only the canonical request and response contracts", () => {
  const schemas = swaggerSpec.components.schemas;
  assert.deepEqual(schemas.BookingStatus.enum, [
    "PENDING", "CONFIRMED", "CANCELLED", "CHECKED_IN", "CHECKED_OUT", "NO_SHOW", "OVERDUE",
  ]);
  assert.equal(schemas.BookingCreateRequest.additionalProperties, false);
  assert.equal(schemas.StaffBookingCreateRequest.additionalProperties, false);
  assert.deepEqual(Object.keys(schemas.BookingReassignmentRequest.properties), ["roomId"]);
  assert.equal(schemas.BookingReassignmentRequest.additionalProperties, false);
  for (const stale of ["checkIn", "checkOut", "arrivalTime", "fullName", "phone", "promoCode"])
    assert.equal(schemas.BookingCreateRequest.properties[stale], undefined);
  assert.deepEqual(Object.keys(schemas.BookingResponse.properties).sort(), [
    "bookingCode", "bookingForSomeoneElse", "cancelReason", "checkInDate", "checkOutDate",
    "customer", "depositPaidAmount", "estimatedArrivalTime", "finalAmount", "guestEmail",
    "guestName", "guestPhone", "hasReview", "id", "inspected", "inspectionTaskId", "invoiceId",
    "refundable", "remainingAmount", "room", "roomAmount", "roomDiscountAmount", "roomFinalAmount",
    "roomPaymentPaidAmount", "staff", "status",
  ]);
});

test("all mounted Booking routes are documented with exact auth and focused lifecycle paths", () => {
  const actual = [...expressOperations()].filter((operation) => operation.includes("/bookings"));
  const documented = [...documentedOperations()].filter((operation) => operation.includes("/bookings"));
  assert.deepEqual(documented.sort(), actual.sort());
  assert.deepEqual(swaggerSpec.paths["/api/bookings"].post.security, [{}, { bearerAuth: [] }]);
  for (const [path, item] of Object.entries(swaggerSpec.paths)) {
    if (!path.startsWith("/api/staff/bookings")) continue;
    for (const method of methods)
      if (item[method]) assert.deepEqual(item[method].security, [{ bearerAuth: [] }]);
  }
  for (const [path, item] of Object.entries(swaggerSpec.paths)) {
    if (path.startsWith("/api/staff/bookings"))
      for (const method of methods) if (item[method]) assert.notEqual(item[method].deprecated, true);
  }
  assert.equal(swaggerSpec.paths["/api/bookings/{id}/status"], undefined);
  assert.equal(swaggerSpec.paths["/api/staff/bookings/{id}/status"], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/bookings/{id}/status"], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/bookings"], undefined);
});

test("every OpenAPI response has a description", () => {
  for (const [path, item] of Object.entries(swaggerSpec.paths))
    for (const method of methods)
      if (item[method]) for (const [status, response] of Object.entries(item[method].responses || {}))
        assert.equal(typeof response.description, "string", `${method.toUpperCase()} ${path} ${status}`);
});

test("normal API errors use the neutral schema and status-correct examples", () => {
  assert.equal(swaggerSpec.components.schemas.ErrorResponse.properties.message.example, undefined);
  const statuses = new Set(["401", "403", "404", "409", "500"]);
  for (const [path, item] of Object.entries(swaggerSpec.paths)) {
    if (!path.startsWith("/api/")) continue;
    for (const method of methods) {
      for (const [status, response] of Object.entries(item[method]?.responses || {})) {
        if (!statuses.has(status)) continue;
        const example = response.content?.["application/json"]?.example;
        assert.equal(example?.success, false, `${method.toUpperCase()} ${path} ${status}`);
        assert.match(example?.message || "", /\S/, `${method.toUpperCase()} ${path} ${status}`);
        if (status === "500") assert.equal(example.message, "Internal server error");
        if (status !== "401") assert.notEqual(example.message, "Unauthenticated");
      }
    }
  }
});

test("every local schema reference resolves", () => {
  const serialized = JSON.stringify(swaggerSpec);
  const references = [...serialized.matchAll(/#\/components\/schemas\/([^"}]+)/g)].map((match) => match[1]);
  for (const name of new Set(references))
    assert.ok(swaggerSpec.components.schemas[name], `Missing schema referenced as ${name}`);
});
