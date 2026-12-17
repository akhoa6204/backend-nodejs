import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { adminBookingsRouter, bookingsRouter } from "../src/routes/booking.routes.js";
import { paymentRouter } from "../src/routes/payment.routes.js";
import { mapBookingReassignmentRequest } from "../src/services/booking/reassign.service.js";
import { BLOCKING_BOOKING_STATUSES } from "../src/constants/booking.constants.js";
import { mapBookingCreateRequest } from "../src/services/booking/create.service.js";

const route = (router, method, path) => router.stack.find(
  (layer) => layer.route?.path === path && layer.route.methods[method],
);

async function javascriptSources(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, directory);
    if (entry.isDirectory()) return javascriptSources(path);
    return entry.name.endsWith(".js") ? [path] : [];
  }));
  return nested.flat();
}

test("final Booking route inventory contains no duplicate or generic status mutation route", () => {
  const operations = (router) => router.stack.flatMap((layer) =>
    layer.route
      ? Object.keys(layer.route.methods).map((method) => `${method.toUpperCase()} ${layer.route.path}`)
      : [],
  );
  assert.deepEqual(operations(bookingsRouter), [
    "GET /", "POST /", "POST /:bookingId/review", "GET /:id", "PATCH /:id/cancel", "GET /:id/invoice",
    "GET /:id/requests", "POST /:id/requests", "PATCH /:id/requests/:requestId/cancel",
  ]);
  assert.deepEqual(operations(adminBookingsRouter), [
    "GET /", "POST /", "GET /calendar", "PATCH /:id/confirm", "PATCH /:id/check-in",
    "PATCH /:id/check-out", "GET /:id/extension", "PATCH /:id/extend",
    "GET /:id/late-checkout", "POST /:id/late-checkout", "PATCH /:id/cancel",
    "PATCH /:id/no-show", "PATCH /:id", "GET /:id",
  ]);
  assert.equal(new Set(operations(adminBookingsRouter)).size, 14);
  assert.equal(operations(adminBookingsRouter).some((item) => item.includes("/:id/status")), false);
});

test("staff Booking routes enforce the final permission catalog", () => {
  assert.equal(route(adminBookingsRouter, "post", "/").route.stack[1].handle.requiredPermission, "BOOKING_CREATE");
  assert.equal(route(adminBookingsRouter, "get", "/").route.stack[1].handle.requiredPermission, "BOOKING_READ");
  assert.equal(route(adminBookingsRouter, "get", "/:id").route.stack[1].handle.requiredPermission, "BOOKING_READ");
  assert.equal(route(adminBookingsRouter, "get", "/calendar").route.stack[1].handle.requiredPermission, "BOOKING_READ");
  assert.equal(route(adminBookingsRouter, "get", "/:id/extension").route.stack[1].handle.requiredPermission, "BOOKING_READ");
  for (const path of ["/:id", "/:id/confirm", "/:id/check-in", "/:id/check-out", "/:id/extend", "/:id/cancel", "/:id/no-show"])
    assert.equal(route(adminBookingsRouter, "patch", path).route.stack[1].handle.requiredPermission, "BOOKING_UPDATE");
});

test("only the canonical staff Booking namespace is mounted", async () => {
  const routeSource = await readFile(new URL("../src/routes/index.js", import.meta.url), "utf8");
  assert.match(routeSource, /\["\/api\/staff\/bookings", adminBookingsRouter\]/);
  assert.doesNotMatch(routeSource, /\["\/api\/admin\/bookings", adminBookingsRouter\]/);
  assert.doesNotMatch(routeSource, /\["\/api\/me\/bookings"/);
});

test("canonical create and generic PATCH reject stale or privileged request fields", () => {
  const canonical = {
    roomId: 2,
    checkInDate: "2026-09-10",
    checkOutDate: "2026-09-11",
    guestName: "Guest",
    guestPhone: "0900000000",
    estimatedArrivalTime: "14:30",
  };
  assert.equal(mapBookingCreateRequest(canonical).estimatedArrivalTime, "14:30:00");
  assert.throws(() => mapBookingCreateRequest({
    roomId: 2, checkIn: "2026-09-10", checkOut: "2026-09-11",
    fullName: "Guest", phone: "0900000000",
  }));
  for (const field of [
    "status", "customerId", "staffId", "invoiceId", "finalAmount",
    "promotionCode", "quotaUsed", "cancelReason", "checkInDate", "checkOutDate",
  ]) {
    assert.throws(
      () => mapBookingReassignmentRequest({ roomId: 2, [field]: field === "status" ? "CHECKED_IN" : 1 }),
      (error) => error.code === "INVALID_BOOKING_UPDATE",
    );
  }
});

test("availability and source status writes match the approved lifecycle matrix", async () => {
  assert.deepEqual([...BLOCKING_BOOKING_STATUSES], ["PENDING", "CONFIRMED", "OVERDUE", "CHECKED_IN"]);
  const bookingSource = await Promise.all([
    "../src/services/booking/create.service.js",
    "../src/services/booking/confirm.service.js",
    "../src/services/booking/stay.service.js",
    "../src/services/booking/cancel.service.js",
    "../src/services/booking/no-show.service.js",
    "../src/services/booking/expiration.service.js",
  ].map((path) => readFile(new URL(path, import.meta.url), "utf8")))
    .then((sources) => sources.join("\n"));
  const noShowSource = await readFile(new URL("../src/services/booking/expiration.service.js", import.meta.url), "utf8");
  for (const status of ["PENDING", "CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "CANCELLED"])
    assert.match(bookingSource, new RegExp(`status: "${status}"`));
  assert.match(noShowSource, /where:\s*\{\s*id: bookingId,\s*status: "PENDING",?\s*\}[\s\S]*data:\s*\{\s*status: "NO_SHOW",?\s*\}/);
  assert.doesNotMatch(bookingSource, /data:\s*\{\s*status:\s*(?:body|req\.|input\.)/);
});

test("Booking feature exclusively owns canonical check-in and checkout", async () => {
  const [routes, controller, stay] = await Promise.all([
    "../src/routes/booking.routes.js",
    "../src/controllers/booking.controller.js",
    "../src/services/booking/stay.service.js",
  ].map((path) => readFile(new URL(path, import.meta.url), "utf8")));

  assert.match(routes, /checkInStaffBooking/);
  assert.match(routes, /checkOutStaffBooking/);
  assert.match(controller, /from "\.\.\/services\/booking\/stay\.service\.js"/);
  assert.match(stay, /export function checkInBooking/);
  assert.match(stay, /export function checkOutBooking/);
});

test("clients cannot declare Payment SUCCESS through a customer-facing route", () => {
  const patch = route(paymentRouter, "patch", "/:id");
  assert.equal(patch, undefined);
});

test("unpaid scheduler has no HTTP trigger and both jobs start only from server bootstrap", async () => {
  const bookingOperations = adminBookingsRouter.stack
    .concat(bookingsRouter.stack)
    .filter((layer) => layer.route)
    .map((layer) => layer.route.path);
  assert.equal(bookingOperations.some((path) => /scheduler|cron/i.test(path)), false);
  const appSource = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
  const serverSource = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  assert.doesNotMatch(appSource, /startBookingNoShowScheduler/);
  assert.match(serverSource, /startBookingNoShowScheduler\(\)/);
  assert.match(serverSource, /startBookingOverdueScheduler\(\)/);
});

test("Booking controller is HTTP-only and centralized response-owned", async () => {
  const controller = await readFile(new URL("../src/controllers/booking.controller.js", import.meta.url), "utf8");
  assert.match(controller, /from "\.\.\/utils\/response\.js"/);
  assert.doesNotMatch(controller, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.doesNotMatch(controller, /\$transaction|FOR UPDATE/);
  assert.doesNotMatch(controller, /prisma\.(?:booking|room|invoice|payment|housekeepingTask)\.(?:create|update|updateMany|delete)/);
});

test("Booking schedulers are trigger-only delegates without duplicated domain policy", async () => {
  const [noShowJob, overdueJob] = await Promise.all([
    "../src/jobs/booking-no-show.job.js",
    "../src/jobs/booking-overdue.job.js",
  ].map((path) => readFile(new URL(path, import.meta.url), "utf8")));
  assert.match(noShowJob, /expirePendingBookings/);
  assert.match(overdueJob, /markPaidBookingsOverdue/);
  for (const source of [noShowJob, overdueJob]) {
    assert.doesNotMatch(source, /client\.booking\.|client\.payment\.|FOR UPDATE/);
    assert.doesNotMatch(source, /status:\s*"(?:PENDING|CONFIRMED|OVERDUE|NO_SHOW)"/);
  }
});

test("Booking legacy ownership paths and compatibility shims remain absent", async () => {
  const sourceRoot = new URL("../src/", import.meta.url);
  for (const path of [
    "controllers/admin/bookings.controller.js",
    "controllers/common/booking.controller.js",
    "routes/bookings.routes.js",
    "utils/booking.js",
  ]) await assert.rejects(access(new URL(path, sourceRoot)));

  const sources = await javascriptSources(sourceRoot);
  const production = (await Promise.all(sources.map((path) => readFile(path, "utf8")))).join("\n");
  for (const oldPath of [
    "controllers/admin/bookings.controller",
    "controllers/common/booking.controller",
    "routes/bookings.routes",
    "utils/booking",
  ]) assert.equal(production.includes(oldPath), false, oldPath);
});

test("Booking confirmation dispatch remains after the database transaction", async () => {
  const source = await readFile(
    new URL("../src/services/booking/confirm.service.js", import.meta.url),
    "utf8",
  );
  const transaction = source.indexOf("await client.$transaction");
  const dispatch = source.indexOf("await dispatchBookingConfirmationEmailIfNeeded");
  assert.ok(transaction >= 0);
  assert.ok(dispatch > transaction);
});
