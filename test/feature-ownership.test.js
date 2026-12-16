import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sourceRoot = join(root, "src");

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : [path];
  }).filter((path) => path.endsWith(".js"));
}

// Validators, presenters and constants together form a feature's request/response contract.
function featureContract(feature) {
  return [
    join(sourceRoot, "validators", `${feature}.validator.js`),
    join(sourceRoot, "presenters", `${feature}.presenter.js`),
    join(sourceRoot, "constants", `${feature}.constants.js`),
  ].filter((path) => existsSync(path)).map((path) => readFileSync(path, "utf8")).join("\n");
}

test("source follows the layered MVC structure", () => {
  assert.deepEqual(
    readdirSync(sourceRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(),
    [
      "config",
      "constants",
      "controllers",
      "docs",
      "integrations",
      "jobs",
      "middlewares",
      "presenters",
      "routes",
      "services",
      "utils",
      "validators",
    ],
  );

  for (const legacyDirectory of [
    "amenity", "auth", "booking", "dashboard", "employee", "extra-service",
    "housekeeping", "invoice", "payment", "promotion", "review", "room",
    "room-type", "shift", "lib", "middleware", "contracts", join("controllers", "webhook"),
  ]) assert.equal(existsSync(join(sourceRoot, legacyDirectory)), false, legacyDirectory);

  const suffixByLayer = {
    controllers: /\.controller\.js$/,
    routes: /(?:\.routes|^index)\.js$/,
    services: /\.service\.js$/,
    middlewares: /\.middleware\.js$/,
    validators: /\.validator\.js$/,
    presenters: /\.presenter\.js$/,
    jobs: /\.job\.js$/,
  };
  for (const [layer, suffix] of Object.entries(suffixByLayer)) {
    for (const path of sourceFiles(join(sourceRoot, layer))) {
      assert.match(path.split("/").pop(), suffix, path);
    }
  }

  for (const path of sourceFiles(join(sourceRoot, "controllers"))) {
    assert.doesNotMatch(readFileSync(path, "utf8"), /from ["'][^"']*jobs\//, path);
  }

  const routes = readFileSync(join(sourceRoot, "routes", "index.js"), "utf8");
  for (const feature of [
    "amenity", "extra-service", "review", "dashboard", "shift", "employee", "room",
    "room-type", "promotion", "invoice", "housekeeping", "auth", "payment", "booking", "webhook",
  ]) assert.match(routes, new RegExp(`\\./${feature}\\.routes\\.js`), feature);

  const bookingRoutes = readFileSync(join(sourceRoot, "routes/booking.routes.js"), "utf8");
  const roomTypeRoutes = readFileSync(join(sourceRoot, "routes/room-type.routes.js"), "utf8");
  const dashboardRoutes = readFileSync(join(sourceRoot, "routes/dashboard.routes.js"), "utf8");
  assert.match(bookingRoutes, /registerBookingReviewRoutes\(bookingsRouter\)/);
  assert.match(roomTypeRoutes, /registerRoomTypeReviewRoutes\(roomTypeRoute\)/);
  assert.match(dashboardRoutes, /registerDashboardReviewRoutes\(staffStatsRoutes\)/);
});

test("realtime transport, Booking authorization and Housekeeping publication have explicit owners", () => {
  const socket = readFileSync(join(sourceRoot, "integrations/realtime/socket.js"), "utf8");
  const bookingRealtime = readFileSync(join(sourceRoot, "integrations/realtime/booking.realtime.js"), "utf8");
  const inspectionPublisher = readFileSync(
    join(sourceRoot, "integrations", "realtime", "room-inspection.realtime.js"),
    "utf8",
  );
  const housekeeping = readFileSync(join(sourceRoot, "controllers/housekeeping.controller.js"), "utf8");
  const server = readFileSync(join(sourceRoot, "server.js"), "utf8");
  const app = readFileSync(join(sourceRoot, "app.js"), "utf8");

  assert.match(socket, /new Server\(server/);
  assert.match(socket, /canSubscribeToBooking/);
  assert.doesNotMatch(socket, /customer:\s*\{\s*select:\s*\{\s*userId:/);
  assert.match(bookingRealtime, /customer:\s*\{\s*select:\s*\{\s*userId:/);
  assert.match(bookingRealtime, /permissions\.includes\("BOOKING_READ"\)/);
  assert.match(inspectionPublisher, /bookingRoom\(bookingId\)/);
  assert.match(inspectionPublisher, /emit\("room_inspected"/);
  assert.match(housekeeping, /publishRoomInspected/);
  assert.doesNotMatch(housekeeping, /getIO|socket\.io|io\.to|\.emit\(|booking_/);
  assert.match(server, /initSocket\(server\)/);
  assert.equal((server.match(/initSocket\(server\)/g) || []).length, 1);
  assert.doesNotMatch(app, /initSocket|socket\.io/);
});

test("Booking owns routes, reads, presentation, and migrated lifecycle capabilities", () => {
  const routes = readFileSync(join(sourceRoot, "routes/booking.routes.js"), "utf8");
  const controller = readFileSync(join(sourceRoot, "controllers/booking.controller.js"), "utf8");
  const contract = featureContract("booking");
  const createService = readFileSync(join(sourceRoot, "services/booking/create.service.js"), "utf8");
  const confirmationService = readFileSync(
    join(sourceRoot, "services/booking/confirm.service.js"),
    "utf8",
  );
  const cancellationService = readFileSync(
    join(sourceRoot, "services/booking/cancel.service.js"),
    "utf8",
  );
  const reassignmentService = readFileSync(
    join(sourceRoot, "services/booking/reassign.service.js"),
    "utf8",
  );
  const noShowService = readFileSync(
    join(sourceRoot, "services/booking/no-show.service.js"),
    "utf8",
  );
  const expirationService = readFileSync(
    join(sourceRoot, "services/booking/expiration.service.js"),
    "utf8",
  );

  assert.doesNotMatch(routes, /controllers\/common\/booking\.controller\.js/);
  assert.doesNotMatch(routes, /controllers\/admin\/bookings\.controller\.js/);
  assert.doesNotMatch(controller, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  for (const capability of [
    "listCustomerBookings",
    "getCustomerBookingById",
    "listStaffBookings",
    "getStaffBookingById",
  ]) assert.match(controller, new RegExp(capability));
  assert.match(contract, /bookingReadInclude/);
  assert.match(contract, /presentBooking/);
  assert.match(contract, /bookingPagination/);
  assert.match(createService, /createAtomicBooking/);
  assert.match(createService, /SELECT id FROM \\`Room\\` WHERE id/);
  assert.match(createService, /assertNoBookingOverlap/);
  assert.match(createService, /reservePromotionQuota/);
  assert.match(createService, /createBookingInvoice/);
  assert.match(confirmationService, /confirmBookingInTransaction/);
  assert.match(confirmationService, /SELECT id FROM Booking WHERE id/);
  assert.match(confirmationService, /dispatchBookingConfirmationEmailIfNeeded/);
  assert.match(cancellationService, /cancelBookingInTransaction/);
  assert.match(cancellationService, /reserveCancellationRefundsInTransaction/);
  assert.match(reassignmentService, /reassignBookingRoomInTransaction/);
  assert.match(reassignmentService, /SELECT id FROM Room WHERE id/);
  assert.match(noShowService, /resolveOverdueBookingNoShowInTransaction/);
  assert.match(expirationService, /transitionExpiredPendingBooking/);
  assert.match(expirationService, /transitionPaidConfirmedBookingOverdue/);
});

test("Payment owns contract, lifecycle, reconciliation, refunds, and provider identity", () => {
  const adminController = readFileSync(join(sourceRoot, "controllers/payment-admin.controller.js"), "utf8");
  const customerController = readFileSync(join(sourceRoot, "controllers/payment.controller.js"), "utf8");
  const contract = featureContract("payment");
  const service = readFileSync(join(sourceRoot, "services/payment/payment.service.js"), "utf8");
  const reconciliation = readFileSync(join(sourceRoot, "services/payment/reconciliation.service.js"), "utf8");
  const refund = readFileSync(join(sourceRoot, "services/payment/refund.service.js"), "utf8");
  const expiration = readFileSync(join(sourceRoot, "services/payment/expiration.service.js"), "utf8");
  const payload = readFileSync(join(sourceRoot, "integrations", "sepay.js"), "utf8");

  for (const controller of [adminController, customerController])
    assert.doesNotMatch(controller, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.match(contract, /PAYMENT_DETAIL_SELECT/);
  assert.match(contract, /presentPayment/);
  assert.match(service, /invalidateCompetingPendingCollectionPayments/);
  assert.match(service, /updatePaymentStatus/);
  assert.match(reconciliation, /reconcileSePayPayment/);
  assert.match(reconciliation, /bindProviderEvent/);
  assert.match(refund, /createRefund/);
  assert.match(refund, /completeCashRefund/);
  assert.match(expiration, /expirePendingPayments/);
  assert.match(expiration, /transitionExpiredPendingPayment/);
  assert.doesNotMatch(payload, /prisma|\$transaction|PaymentStatus|BookingStatus/);
});

test("Auth owns identity, token, profile, and password-reset use cases", () => {
  const controller = readFileSync(join(sourceRoot, "controllers/auth.controller.js"), "utf8");
  const service = readFileSync(join(sourceRoot, "services/auth.service.js"), "utf8");
  const contract = featureContract("auth");
  const token = readFileSync(join(sourceRoot, "services/auth-token.service.js"), "utf8");
  const resetEmail = readFileSync(join(sourceRoot, "integrations/mail/password-reset-email.js"), "utf8");
  const mailClient = readFileSync(join(sourceRoot, "integrations", "mail", "mail.client.js"), "utf8");

  assert.doesNotMatch(controller, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  for (const capability of [
    "authenticateCredentials", "refreshAccessToken", "revokeToken",
    "createPasswordResetRequest", "replacePasswordFromReset",
    "getCurrentProfile", "updateCurrentProfile", "changeCurrentPassword",
  ]) assert.match(service, new RegExp(capability));
  assert.match(contract, /canonicalUserRole/);
  assert.match(contract, /presentUser/);
  assert.match(contract, /parseProfileUpdateBody/);
  assert.match(token, /algorithm: "HS256"/);
  assert.match(token, /verifyRefreshableToken/);
  assert.match(resetEmail, /\.\/mail\.client\.js/);
  assert.doesNotMatch(mailClient, /reset-password|passwordResetToken|prisma/);
  assert.doesNotMatch(mailClient, /console\.(?:log|warn|error)/);
});

test("Housekeeping owns contract, assignment, lifecycle, and lock orchestration", () => {
  const controller = readFileSync(join(sourceRoot, "controllers/housekeeping.controller.js"), "utf8");
  const contract = featureContract("housekeeping");
  const service = readFileSync(join(sourceRoot, "services/housekeeping.service.js"), "utf8");

  assert.doesNotMatch(controller, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.match(contract, /validateHousekeepingCreate/);
  assert.match(contract, /validateHousekeepingUpdate/);
  assert.match(contract, /presentHousekeepingTask/);
  assert.match(service, /selectAvailableHousekeepingStaff/);
  assert.match(service, /createHousekeepingTaskInTransaction/);
  assert.match(service, /updateHousekeepingTaskInTransaction/);
  assert.match(service, /SELECT id FROM Staff WHERE/);
  assert.match(service, /SELECT id FROM Booking WHERE/);
  assert.match(service, /SELECT id FROM Room WHERE/);
  assert.match(service, /SELECT id FROM HousekeepingTask WHERE/);
  assert.match(service, /isolationLevel: "ReadCommitted"/);
});

test("Invoice owns accounting and subordinate InvoiceItem transaction behavior", () => {
  const contract = featureContract("invoice");
  const service = readFileSync(join(sourceRoot, "services/invoice.service.js"), "utf8");
  const itemService = readFileSync(join(sourceRoot, "services/invoice-item.service.js"), "utf8");
  const controllers = ["invoice-admin.controller.js", "invoice.controller.js", "invoice-item.controller.js"]
    .map((file) => readFileSync(join(sourceRoot, "controllers", file), "utf8"));

  for (const controller of controllers)
    assert.doesNotMatch(controller, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.match(contract, /INVOICE_DETAIL_SELECT/);
  assert.match(contract, /presentInvoice/);
  assert.match(service, /calculateInvoiceTotals/);
  assert.match(service, /calculatePaymentAccounting/);
  assert.match(service, /recalculateInvoice/);
  assert.match(itemService, /isolationLevel: "ReadCommitted"/);
  assert.match(itemService, /SELECT id FROM Booking WHERE/);
  assert.match(itemService, /SELECT id FROM Invoice WHERE/);
  assert.match(itemService, /SELECT id FROM InvoiceItem WHERE/);
});

test("Promotion owns its contract and pricing capability without pass-through layers", () => {
  const controller = readFileSync(join(sourceRoot, "controllers/promotion.controller.js"), "utf8");
  const contract = featureContract("promotion");
  const service = readFileSync(join(sourceRoot, "services/promotion.service.js"), "utf8");

  assert.doesNotMatch(controller, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.doesNotMatch(controller, /prisma/);
  assert.match(service, /validators\/promotion\.validator\.js/);
  assert.match(contract, /validatePromotion/);
  assert.match(contract, /promotionDataFrom/);
  assert.match(contract, /promotionResponse/);
  assert.match(service, /calculatePromotionDiscount/);
  assert.match(service, /resolvePromotionForBooking/);
  assert.match(service, /calculateRoomTypeAutoDiscount/);
  assert.doesNotMatch(service, /success\(|bad\(|res\./);
});

test("RoomType owns orchestration while Cloudinary remains an integration adapter", () => {
  const adminController = readFileSync(join(sourceRoot, "controllers/room-type-admin.controller.js"), "utf8");
  const publicController = readFileSync(join(sourceRoot, "controllers/room-type.controller.js"), "utf8");
  const service = readFileSync(join(sourceRoot, "services/room-type.service.js"), "utf8");
  const cloudinaryClient = readFileSync(join(sourceRoot, "integrations", "cloudinary.js"), "utf8");

  assert.doesNotMatch(adminController, /integrations\/cloudinary/);
  assert.doesNotMatch(adminController, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.doesNotMatch(publicController, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.match(adminController, /services\/room-type\.service\.js/);
  assert.match(service, /\.\.\/integrations\/cloudinary\.js/);
  assert.match(service, /uploadRoomTypeImages/);
  assert.match(service, /cleanupCloudinaryImages/);
  assert.doesNotMatch(cloudinaryClient, /prisma|roomType\.(create|update)|\$transaction/);
});
