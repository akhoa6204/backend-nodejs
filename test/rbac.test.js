import test from "node:test";
import assert from "node:assert/strict";
import {
  ALL_PERMISSIONS,
  normalizeRole,
  permissionsForRole,
  scopeForRole,
} from "../src/constants/permissions.js";
import {
  requireAnyPermission,
  requirePermission,
  requireRole,
} from "../src/middlewares/auth.middleware.js";
import { createAccessToken, getUserRoles, verifyAccessToken } from "../src/services/auth-token.service.js";
import { adminBookingsRouter, bookingsRouter } from "../src/routes/booking.routes.js";
import { adminRoomsRouter } from "../src/routes/room.routes.js";
import { roomTypeAdminRoute } from "../src/routes/room-type.routes.js";
import { adminPromotionsRouter } from "../src/routes/promotion.routes.js";
import { staffEmployeesRouter } from "../src/routes/employee.routes.js";
import { staffExtraServicesRouter } from "../src/routes/extra-service.routes.js";
import { houseKeepingRoutes } from "../src/routes/housekeeping.routes.js";
import { invoiceRoutes } from "../src/routes/invoice.routes.js";
import { adminPaymentRouter, staffPaymentRouter } from "../src/routes/payment.routes.js";
import { reviewsRouter, staffReviewsRouter } from "../src/routes/review.routes.js";
import { amenitiesRouter } from "../src/routes/amenity.routes.js";
import { staffShiftsRouter } from "../src/routes/shift.routes.js";
import { staffStatsRoutes } from "../src/routes/dashboard.routes.js";

const originalEnv = { ...process.env };
test.beforeEach(() => {
  process.env.JWT_SECRET = "rbac-test-secret";
  process.env.JWT_ISSUER = "anhkhoa.com";
  process.env.JWT_VALID_DURATION = "60";
});
test.after(() => { process.env = originalEnv; });

const response = () => {
  const state = { status: null, body: null };
  return {
    state,
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
};

const run = (middleware, user) => {
  const res = response();
  let nextCalled = false;
  middleware({ user }, res, () => { nextCalled = true; });
  return { ...res.state, nextCalled };
};

test("canonical role mapping covers legacy and Java names", () => {
  assert.equal(normalizeRole("CUSTOMER"), "USER");
  assert.equal(normalizeRole("USER"), "USER");
  assert.equal(normalizeRole("RECEPTION"), "RECEPTIONIST");
  assert.equal(normalizeRole("ROLE_RECEPTIONIST"), "RECEPTIONIST");
  assert.equal(normalizeRole("HOUSEKEEPING"), "HOUSEKEEPING");
  assert.equal(normalizeRole("MANAGER"), "MANAGER");
  assert.equal(normalizeRole("ADMIN"), "ADMIN");
  assert.deepEqual(
    getUserRoles({
      type: "STAFF",
      staff: { position: "RECEPTION", isAdmin: true },
    }),
    { role: "ADMIN", roleName: "ADMIN" },
  );
});

test("Admin and Manager receive the complete Java permission catalog", () => {
  assert.deepEqual(permissionsForRole("ADMIN"), ALL_PERMISSIONS);
  assert.deepEqual(permissionsForRole("MANAGER"), ALL_PERMISSIONS);
});

test("Receptionist permissions match Java and exclude deletes", () => {
  const permissions = permissionsForRole("RECEPTION");
  for (const permission of [
    "ROOM_READ", "ROOM_UPDATE", "ROOM_TYPE_READ", "ROOM_TYPE_UPDATE",
    "PROMOTION_READ", "EXTRA_SERVICE_READ", "USER_READ",
  ]) assert.ok(permissions.includes(permission));
  for (const permission of [
    "ROOM_DELETE", "ROOM_TYPE_DELETE", "PROMOTION_UPDATE",
    "EXTRA_SERVICE_CREATE", "USER_UPDATE",
  ]) assert.ok(!permissions.includes(permission));
});

test("Housekeeping has only its task, shift, user, assignment and issue-report permissions", () => {
  assert.deepEqual(permissionsForRole("HOUSEKEEPING"), [
    "HOUSEKEEPING_TASK_CREATE", "HOUSEKEEPING_TASK_READ",
    "HOUSEKEEPING_TASK_UPDATE", "SHIFT_READ", "USER_READ",
    "STAFF_SHIFT_ASSIGNMENT_READ",
    "MAINTENANCE_CREATE", "MAINTENANCE_READ",
    "GUEST_REQUEST_READ", "GUEST_REQUEST_UPDATE",
  ]);
  for (const permission of [
    "BOOKING_READ", "MAINTENANCE_UPDATE", "PAYMENT_CREATE", "INVOICE_READ",
    "REVIEW_UPDATE", "EXTRA_SERVICE_READ",
  ]) assert.ok(!permissionsForRole("HOUSEKEEPING").includes(permission));
});

test("User permission set matches the Java fixed role", () => {
  assert.deepEqual(permissionsForRole("CUSTOMER"), [
    "BOOKING_CREATE", "BOOKING_READ", "BOOKING_UPDATE",
    "PAYMENT_CREATE", "ROOM_READ", "ROOM_TYPE_READ",
    "PROMOTION_READ", "ROOM_TYPE_IMAGE_READ", "USER_READ", "AMENITY_READ",
    "INVOICE_READ", "REVIEW_READ", "REVIEW_CREATE",
  ]);
});

test("customers cannot receive PAYMENT_UPDATE through aliases or JWT scope", () => {
  assert.equal(permissionsForRole("USER").includes("PAYMENT_UPDATE"), false);
  assert.equal(permissionsForRole("CUSTOMER").includes("PAYMENT_UPDATE"), false);
  assert.equal(scopeForRole("USER").includes("PAYMENT_UPDATE"), false);
});

test("REFUND_CREATE is limited to Admin and Manager", () => {
  for (const role of ["ADMIN", "MANAGER"])
    assert.equal(permissionsForRole(role).includes("REFUND_CREATE"), true);
  for (const role of ["RECEPTIONIST", "HOUSEKEEPING", "USER", "CUSTOMER"])
    assert.equal(permissionsForRole(role).includes("REFUND_CREATE"), false);
  assert.equal(scopeForRole("ADMIN").includes("REFUND_CREATE"), true);
  assert.equal(scopeForRole("MANAGER").includes("REFUND_CREATE"), true);
});

test("JWT scope contains canonical role and permissions while legacy role remains", () => {
  const token = createAccessToken({
    id: 7, email: "reception@example.com", type: "STAFF",
    staff: { position: "RECEPTION", isAdmin: false },
  });
  const payload = verifyAccessToken(token);
  assert.equal(payload.role, "RECEPTION");
  assert.equal(payload.roleName, "RECEPTIONIST");
  assert.equal(payload.scope, scopeForRole("RECEPTIONIST"));
  assert.match(payload.scope, /ROLE_RECEPTIONIST/);
  assert.match(payload.scope, /BOOKING_CREATE/);
});

test("permission middleware returns 401/403 and calls next when allowed", () => {
  assert.deepEqual(run(requirePermission("ROOM_READ"), null), {
    status: 401, body: { success: false, message: "Unauthorized" }, nextCalled: false,
  });
  assert.equal(run(requirePermission("BOOKING_READ"), { role: "HOUSEKEEPING" }).status, 403);
  assert.equal(run(requirePermission("ROOM_DELETE"), {
    role: "HOUSEKEEPING", permissions: ["ROOM_DELETE"],
  }).status, 403);
  assert.equal(run(requirePermission("HOUSEKEEPING_TASK_CREATE"), { role: "HOUSEKEEPING" }).nextCalled, true);
  assert.equal(run(requirePermission("ROOM_UPDATE"), { role: "RECEPTION" }).nextCalled, true);
});

test("requireAnyPermission and role aliases work", () => {
  assert.equal(run(requireAnyPermission(["ROOM_DELETE", "ROOM_READ"]), { role: "RECEPTION" }).nextCalled, true);
  assert.equal(run(requireAnyPermission(["ROOM_DELETE"]), { role: "RECEPTION" }).status, 403);
  assert.equal(run(requireRole("RECEPTIONIST"), { role: "RECEPTION" }).nextCalled, true);
  assert.equal(run(requireRole("ADMIN"), { role: "RECEPTION" }).status, 403);
});

function routePermission(router, method, path) {
  const layer = router.stack.find(
    (item) => item.route?.path === path && item.route.methods[method],
  );
  return layer?.route.stack
    .map((item) => item.handle.requiredPermission)
    .find(Boolean);
}

test("route policies use Java permissions", () => {
  const policies = [
    [adminBookingsRouter, "get", "/", "BOOKING_READ"],
    [adminBookingsRouter, "post", "/", "BOOKING_CREATE"],
    [bookingsRouter, "post", "/:bookingId/review", "REVIEW_CREATE"],
    [adminRoomsRouter, "patch", "/:id", "ROOM_UPDATE"],
    [roomTypeAdminRoute, "patch", "/:id", "ROOM_TYPE_UPDATE"],
    [adminPromotionsRouter, "get", "/", "PROMOTION_READ"],
    [staffEmployeesRouter, "get", "/", "USER_READ"],
    [staffExtraServicesRouter, "get", "/", "EXTRA_SERVICE_READ"],
    [staffExtraServicesRouter, "get", "/:id", "EXTRA_SERVICE_READ"],
    [staffExtraServicesRouter, "post", "/", "EXTRA_SERVICE_CREATE"],
    [staffExtraServicesRouter, "patch", "/:id", "EXTRA_SERVICE_UPDATE"],
    [staffExtraServicesRouter, "delete", "/:id", "EXTRA_SERVICE_DELETE"],
    [houseKeepingRoutes, "post", "/", "HOUSEKEEPING_TASK_CREATE"],
    [invoiceRoutes, "get", "/:id", "INVOICE_READ"],
    [adminPaymentRouter, "post", "/", "PAYMENT_CREATE"],
    [staffPaymentRouter, "post", "/:paymentId/refunds", "REFUND_CREATE"],
    [staffReviewsRouter, "get", "/", "REVIEW_READ"],
    [staffReviewsRouter, "get", "/stats", "REVIEW_READ"],
    [staffReviewsRouter, "patch", "/:id/active", "REVIEW_UPDATE"],
    [amenitiesRouter, "get", "/", "AMENITY_READ"],
    [staffShiftsRouter, "post", "/", "SHIFT_CREATE"],
  ];
  for (const [router, method, path, permission] of policies) {
    assert.equal(routePermission(router, method, path), permission, `${method} ${path}`);
  }
});

test("canonical dashboard role policy remains Admin, Manager and Receptionist compatible", () => {
  const summary = staffStatsRoutes.stack.find(
    (item) => item.route?.path === "/overview" && item.route.methods.get,
  );
  const roles = summary.route.stack
    .map((item) => item.handle.requiredRoles)
    .find(Boolean);
  assert.deepEqual(roles, ["ADMIN", "MANAGER", "RECEPTIONIST"]);
});
