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

test("migrated features have responsibility-driven runtime composition", () => {
  assert.deepEqual(
    readdirSync(join(sourceRoot, "amenity")).sort(),
    ["controller.js", "routes.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "extra-service")).sort(),
    ["contract.js", "controller.js", "routes.js", "service.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "review")).sort(),
    ["controller.js", "routes.js", "service.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "dashboard")).sort(),
    ["controller.js", "query.js", "routes.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "shift")).sort(),
    ["contract.js", "controller.js", "import-service.js", "query.js", "routes.js", "service.js", "upload.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "employee")).sort(),
    ["contract.js", "controller.js", "routes.js", "service.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "room")).sort(),
    ["admin-controller.js", "contract.js", "public-controller.js", "routes.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "room-type")).sort(),
    ["admin-controller.js", "contract.js", "public-controller.js", "routes.js", "service.js", "upload.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "integrations", "cloudinary")).sort(),
    ["client.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "promotion")).sort(),
    ["contract.js", "controller.js", "routes.js", "service.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "invoice")).sort(),
    [
      "admin-controller.js",
      "contract.js",
      "customer-controller.js",
      "item-controller.js",
      "item-service.js",
      "routes.js",
      "service.js",
    ],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "housekeeping")).sort(),
    ["contract.js", "controller.js", "routes.js", "service.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "auth")).sort(),
    ["contract.js", "controller.js", "reset-email.js", "routes.js", "service.js", "token.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "integrations", "mail")).sort(),
    ["client.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "payment")).sort(),
    [
      "admin-controller.js",
      "contract.js",
      "customer-controller.js",
      "expiration.js",
      "initiation.js",
      "provider-event.js",
      "reconciliation.js",
      "refund.js",
      "routes.js",
      "service.js",
    ],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "integrations", "sepay")).sort(),
    ["payload.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "integrations", "realtime")).sort(),
    ["room-inspection.js"],
  );
  assert.deepEqual(
    readdirSync(join(sourceRoot, "booking")).sort(),
    [
      "cancellation-service.js",
      "confirmation-email.js",
      "confirmation-service.js",
      "contract.js",
      "controller.js",
      "create-service.js",
      "expiration-service.js",
      "no-show-service.js",
      "realtime.js",
      "reassignment-service.js",
      "routes.js",
      "stay-service.js",
    ],
  );
  assert.equal(existsSync(join(sourceRoot, "amenity", "service.js")), false);
  assert.equal(existsSync(join(sourceRoot, "amenity", "contract.js")), false);

  for (const oldPath of [
    join("controllers", "admin", "amenities.controller.js"),
    join("controllers", "admin", "services.controller.js"),
    join("routes", "amenities.routes.js"),
    join("routes", "services.routes.js"),
    join("utils", "amenity.js"),
    join("utils", "extraService.js"),
    join("controllers", "common", "reviews.controller.js"),
    join("controllers", "admin", "dashboard.controller.js"),
    join("routes", "reviews.routes.js"),
    join("routes", "dashboard.routes.js"),
    join("utils", "review.js"),
    join("utils", "dashboard.js"),
    join("controllers", "admin", "shifts.controller.js"),
    join("routes", "shifts.routes.js"),
    join("utils", "shift.js"),
    join("utils", "shiftAssignment.js"),
    join("utils", "shiftImport.js"),
    join("middleware", "shiftImportUpload.js"),
    join("controllers", "admin", "employees.controller.js"),
    join("routes", "employees.routes.js"),
    join("utils", "employee.js"),
    join("controllers", "admin", "rooms.controller.js"),
    join("controllers", "common", "rooms.controller.js"),
    join("routes", "rooms.routes.js"),
    join("controllers", "admin", "roomtypes.controller.js"),
    join("controllers", "common", "roomtypes.controller.js"),
    join("routes", "roomTypes.routes.js"),
    join("utils", "roomPresentation.js"),
    join("lib", "cloudinary.js"),
    join("middleware", "upload.js"),
    join("controllers", "admin", "promotions.controller.js"),
    join("routes", "promotions.routes.js"),
    join("utils", "promo.js"),
    join("controllers", "admin", "invoices.controller.js"),
    join("controllers", "common", "invoices.controller.js"),
    join("controllers", "admin", "invoiceItems.controller.js"),
    join("routes", "invoices.routes.js"),
    join("utils", "invoice.js"),
    join("utils", "invoiceItem.js"),
    join("controllers", "admin", "housekeepings.controller.js"),
    join("routes", "housekeepings.routes.js"),
    join("utils", "housekeeping.js"),
    join("controllers", "common", "auth.controller.js"),
    join("routes", "auth.routes.js"),
    join("routes", "me.routes.js"),
    join("utils", "authentication.js"),
    join("utils", "user.js"),
    join("utils", "mailer.js"),
    join("controllers", "admin", "payments.controller.js"),
    join("controllers", "common", "payment.controller.js"),
    join("routes", "payments.routes.js"),
    join("utils", "payment.js"),
    join("utils", "refund.js"),
    join("utils", "providerEvent.js"),
    join("utils", "paymentExpiration.js"),
    join("utils", "paymentOnline.js"),
    join("utils", "paymentPresenter.js"),
    join("utils", "paymentTypes.js"),
    join("utils", "sepay.js"),
    join("routes", "bookings.routes.js"),
    join("controllers", "common", "booking.controller.js"),
    join("controllers", "admin", "bookings.controller.js"),
    join("utils", "booking.js"),
  ]) assert.equal(existsSync(join(sourceRoot, oldPath)), false, oldPath);

  const source = sourceFiles(sourceRoot)
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
  for (const oldImport of [
    ["controllers", "admin", "amenities.controller"].join("/"),
    ["controllers", "admin", "services.controller"].join("/"),
    ["routes", "amenities.routes"].join("/"),
    ["routes", "services.routes"].join("/"),
    ["utils", "amenity"].join("/"),
    ["utils", "extraService"].join("/"),
    ["controllers", "common", "reviews.controller"].join("/"),
    ["controllers", "admin", "dashboard.controller"].join("/"),
    ["routes", "reviews.routes"].join("/"),
    ["routes", "dashboard.routes"].join("/"),
    ["utils", "review"].join("/"),
    ["utils", "dashboard"].join("/"),
    ["controllers", "admin", "shifts.controller"].join("/"),
    ["routes", "shifts.routes"].join("/"),
    ["utils", "shift"].join("/"),
    ["utils", "shiftAssignment"].join("/"),
    ["utils", "shiftImport"].join("/"),
    ["middleware", "shiftImportUpload"].join("/"),
    ["controllers", "admin", "employees.controller"].join("/"),
    ["routes", "employees.routes"].join("/"),
    ["utils", "employee"].join("/"),
    ["controllers", "admin", "rooms.controller"].join("/"),
    ["controllers", "common", "rooms.controller"].join("/"),
    ["routes", "rooms.routes"].join("/"),
    ["controllers", "admin", "roomtypes.controller"].join("/"),
    ["controllers", "common", "roomtypes.controller"].join("/"),
    ["routes", "roomTypes.routes"].join("/"),
    ["utils", "roomPresentation"].join("/"),
    ["lib", "cloudinary"].join("/"),
    ["middleware", "upload"].join("/"),
    ["controllers", "admin", "promotions.controller"].join("/"),
    ["routes", "promotions.routes"].join("/"),
    ["utils", "promo"].join("/"),
    ["controllers", "admin", "invoices.controller"].join("/"),
    ["controllers", "common", "invoices.controller"].join("/"),
    ["controllers", "admin", "invoiceItems.controller"].join("/"),
    ["routes", "invoices.routes"].join("/"),
    ["utils", "invoice.js"].join("/"),
    ["utils", "invoiceItem"].join("/"),
    ["controllers", "admin", "housekeepings.controller"].join("/"),
    ["routes", "housekeepings.routes"].join("/"),
    ["utils", "housekeeping"].join("/"),
    ["controllers", "common", "auth.controller"].join("/"),
    ["routes", "auth.routes"].join("/"),
    ["routes", "me.routes"].join("/"),
    ["utils", "authentication"].join("/"),
    ["utils", "user"].join("/"),
    ["utils", "mailer"].join("/"),
    ["controllers", "admin", "payments.controller"].join("/"),
    ["controllers", "common", "payment.controller"].join("/"),
    ["routes", "payments.routes"].join("/"),
    ["utils", "payment.js"].join("/"),
    ["utils", "refund.js"].join("/"),
    ["utils", "providerEvent.js"].join("/"),
    ["utils", "paymentExpiration.js"].join("/"),
    ["utils", "paymentOnline.js"].join("/"),
    ["utils", "paymentPresenter.js"].join("/"),
    ["utils", "paymentTypes.js"].join("/"),
    ["utils", "sepay.js"].join("/"),
    ["routes", "bookings.routes"].join("/"),
    ["controllers", "admin", "bookings.controller"].join("/"),
    ["utils", "booking"].join("/"),
  ]) assert.equal(source.includes(oldImport), false, oldImport);

  const routes = readFileSync(join(sourceRoot, "routes.js"), "utf8");
  assert.match(routes, /\.\/amenity\/routes\.js/);
  assert.match(routes, /\.\/extra-service\/routes\.js/);
  assert.match(routes, /\.\/review\/routes\.js/);
  assert.match(routes, /\.\/dashboard\/routes\.js/);
  assert.match(routes, /\.\/shift\/routes\.js/);
  assert.match(routes, /\.\/employee\/routes\.js/);
  assert.match(routes, /\.\/room\/routes\.js/);
  assert.match(routes, /\.\/room-type\/routes\.js/);
  assert.match(routes, /\.\/promotion\/routes\.js/);
  assert.match(routes, /\.\/invoice\/routes\.js/);
  assert.match(routes, /\.\/housekeeping\/routes\.js/);
  assert.match(routes, /\.\/auth\/routes\.js/);
  assert.match(routes, /\.\/payment\/routes\.js/);
  assert.match(routes, /\.\/booking\/routes\.js/);

  const bookingRoutes = readFileSync(join(sourceRoot, "booking", "routes.js"), "utf8");
  const roomTypeRoutes = readFileSync(join(sourceRoot, "room-type", "routes.js"), "utf8");
  const dashboardRoutes = readFileSync(join(sourceRoot, "dashboard", "routes.js"), "utf8");
  assert.match(bookingRoutes, /registerBookingReviewRoutes\(bookingsRouter\)/);
  assert.match(roomTypeRoutes, /registerRoomTypeReviewRoutes\(roomTypeRoute\)/);
  assert.match(dashboardRoutes, /registerDashboardReviewRoutes\(staffStatsRoutes\)/);
});

test("realtime transport, Booking authorization and Housekeeping publication have explicit owners", () => {
  const socket = readFileSync(join(sourceRoot, "lib", "socket.js"), "utf8");
  const bookingRealtime = readFileSync(join(sourceRoot, "booking", "realtime.js"), "utf8");
  const inspectionPublisher = readFileSync(
    join(sourceRoot, "integrations", "realtime", "room-inspection.js"),
    "utf8",
  );
  const housekeeping = readFileSync(join(sourceRoot, "housekeeping", "controller.js"), "utf8");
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
  const routes = readFileSync(join(sourceRoot, "booking", "routes.js"), "utf8");
  const controller = readFileSync(join(sourceRoot, "booking", "controller.js"), "utf8");
  const contract = readFileSync(join(sourceRoot, "booking", "contract.js"), "utf8");
  const createService = readFileSync(join(sourceRoot, "booking", "create-service.js"), "utf8");
  const confirmationService = readFileSync(
    join(sourceRoot, "booking", "confirmation-service.js"),
    "utf8",
  );
  const cancellationService = readFileSync(
    join(sourceRoot, "booking", "cancellation-service.js"),
    "utf8",
  );
  const reassignmentService = readFileSync(
    join(sourceRoot, "booking", "reassignment-service.js"),
    "utf8",
  );
  const noShowService = readFileSync(
    join(sourceRoot, "booking", "no-show-service.js"),
    "utf8",
  );
  const expirationService = readFileSync(
    join(sourceRoot, "booking", "expiration-service.js"),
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
  const adminController = readFileSync(join(sourceRoot, "payment", "admin-controller.js"), "utf8");
  const customerController = readFileSync(join(sourceRoot, "payment", "customer-controller.js"), "utf8");
  const contract = readFileSync(join(sourceRoot, "payment", "contract.js"), "utf8");
  const service = readFileSync(join(sourceRoot, "payment", "service.js"), "utf8");
  const reconciliation = readFileSync(join(sourceRoot, "payment", "reconciliation.js"), "utf8");
  const refund = readFileSync(join(sourceRoot, "payment", "refund.js"), "utf8");
  const expiration = readFileSync(join(sourceRoot, "payment", "expiration.js"), "utf8");
  const payload = readFileSync(join(sourceRoot, "integrations", "sepay", "payload.js"), "utf8");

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
  const controller = readFileSync(join(sourceRoot, "auth", "controller.js"), "utf8");
  const service = readFileSync(join(sourceRoot, "auth", "service.js"), "utf8");
  const contract = readFileSync(join(sourceRoot, "auth", "contract.js"), "utf8");
  const token = readFileSync(join(sourceRoot, "auth", "token.js"), "utf8");
  const resetEmail = readFileSync(join(sourceRoot, "auth", "reset-email.js"), "utf8");
  const mailClient = readFileSync(join(sourceRoot, "integrations", "mail", "client.js"), "utf8");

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
  assert.match(resetEmail, /integrations\/mail\/client\.js/);
  assert.doesNotMatch(mailClient, /reset-password|passwordResetToken|prisma/);
  assert.doesNotMatch(mailClient, /console\.(?:log|warn|error)/);
});

test("Housekeeping owns contract, assignment, lifecycle, and lock orchestration", () => {
  const controller = readFileSync(join(sourceRoot, "housekeeping", "controller.js"), "utf8");
  const contract = readFileSync(join(sourceRoot, "housekeeping", "contract.js"), "utf8");
  const service = readFileSync(join(sourceRoot, "housekeeping", "service.js"), "utf8");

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
  const contract = readFileSync(join(sourceRoot, "invoice", "contract.js"), "utf8");
  const service = readFileSync(join(sourceRoot, "invoice", "service.js"), "utf8");
  const itemService = readFileSync(join(sourceRoot, "invoice", "item-service.js"), "utf8");
  const controllers = ["admin-controller.js", "customer-controller.js", "item-controller.js"]
    .map((file) => readFileSync(join(sourceRoot, "invoice", file), "utf8"));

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
  const controller = readFileSync(join(sourceRoot, "promotion", "controller.js"), "utf8");
  const contract = readFileSync(join(sourceRoot, "promotion", "contract.js"), "utf8");
  const service = readFileSync(join(sourceRoot, "promotion", "service.js"), "utf8");

  assert.doesNotMatch(controller, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.match(controller, /\.\/contract\.js/);
  assert.match(contract, /validatePromotion/);
  assert.match(contract, /promotionDataFrom/);
  assert.match(contract, /promotionResponse/);
  assert.match(service, /calculatePromotionDiscount/);
  assert.match(service, /resolvePromotionForBooking/);
  assert.match(service, /calculateRoomTypeAutoDiscount/);
  assert.doesNotMatch(service, /success\(|bad\(|res\./);
});

test("RoomType owns orchestration while Cloudinary remains an integration adapter", () => {
  const adminController = readFileSync(join(sourceRoot, "room-type", "admin-controller.js"), "utf8");
  const publicController = readFileSync(join(sourceRoot, "room-type", "public-controller.js"), "utf8");
  const service = readFileSync(join(sourceRoot, "room-type", "service.js"), "utf8");
  const cloudinaryClient = readFileSync(join(sourceRoot, "integrations", "cloudinary", "client.js"), "utf8");

  assert.doesNotMatch(adminController, /integrations\/cloudinary/);
  assert.doesNotMatch(adminController, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.doesNotMatch(publicController, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json\s*\(/);
  assert.match(adminController, /\.\/service\.js/);
  assert.match(service, /\.\.\/integrations\/cloudinary\/client\.js/);
  assert.match(service, /uploadRoomTypeImages/);
  assert.match(service, /cleanupCloudinaryImages/);
  assert.doesNotMatch(cloudinaryClient, /prisma|roomType\.(create|update)|\$transaction/);
});
