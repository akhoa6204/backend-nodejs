import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { prisma } from "../src/config/prisma.js";
import {
  confirmBooking,
  confirmBookingInTransaction,
} from "../src/services/booking/confirm.service.js";
import {
  dispatchBookingConfirmationEmailIfNeeded,
  loadBookingConfirmationEmailData,
  sendBookingConfirmationEmail,
} from "../src/integrations/mail/booking-confirmation-email.js";
import { reconcileSePayPayment } from "../src/services/payment/reconciliation.service.js";
import { updatePaymentStatus } from "../src/services/payment/payment.service.js";

const LIVE = process.env.RUN_LIVE_MYSQL_BOOKING_EMAIL === "1";
const liveTest = (name, fn) => test(name, { skip: !LIVE }, fn);
const token = randomUUID().replaceAll("-", "");
const prefix = `PHASE154_${token}`;
const short = token.slice(0, 8);
const ids = { bookings: [], rooms: [], users: [], roomTypeId: null, serviceId: null };
let sequence = 0;

const date = (value) => new Date(`${value}T00:00:00.000Z`);

async function createCustomer() {
  const user = await prisma.user.create({ data: {
    fullName: `${prefix} CUSTOMER`, email: `${prefix.toLowerCase()}@example.test`,
    phone: "0900000000", passwordHash: `${prefix}_CREDENTIAL_SENTINEL`,
    customer: { create: {} },
  }, include: { customer: true } });
  ids.users.push(user.id);
  return user.customer;
}

async function createFixture({
  status = "PENDING", email = `${prefix.toLowerCase()}_guest@example.test`,
  emailLocale = "VI", customerId = null, paymentStatus = "SUCCESS",
  paymentMethod = "CASH", label = "CASE",
} = {}) {
  sequence += 1;
  const room = await prisma.room.create({ data: {
    name: `P154${short}${sequence}`, roomTypeId: ids.roomTypeId,
  } });
  ids.rooms.push(room.id);
  const booking = await prisma.booking.create({ data: {
    bookingCode: `${prefix}_${label}_${sequence}`, roomId: room.id, customerId,
    checkIn: date("2042-12-31"), checkOut: date("2043-01-02"),
    fullName: `${prefix} <script>alert(1)</script>`, phone: "0900000000",
    email, emailLocale, status, guestType: customerId ? "SELF" : "OTHER",
  } });
  ids.bookings.push(booking.id);
  const invoice = await prisma.invoice.create({ data: {
    invoiceCode: `${prefix}_INV_${sequence}`, bookingId: booking.id,
    subtotal: "12345.67", discountAmount: "345.67", remainingAmount: "12000.00",
    items: { create: [
      { type: "ROOM", description: "Room", quantity: 1, unitPrice: "10000.50", totalPrice: "10000.50" },
      { type: "SERVICE", description: "Service", quantity: 2, unitPrice: "1000.10", totalPrice: "2000.20", serviceId: ids.serviceId },
      { type: "FEE", description: "Other", quantity: 1, unitPrice: "344.97", totalPrice: "344.97" },
    ] },
    invoicePromotions: { create: {
      promotionId: 999999, promotionCode: `${prefix}_PROMO`,
      promotionName: `${prefix} <svg/onload=1>`, discountType: "FIXED_AMOUNT",
      discountValue: "345.67", discountAmount: "345.67",
    } },
    payments: { create: [
      { type: "DEPOSIT", amount: "0.10", method: "CARD", status: "FAILED" },
      { type: "DEPOSIT", amount: "12000.00", method: paymentMethod, status: paymentStatus,
        paidAt: paymentStatus === "SUCCESS" ? new Date("2042-01-01T01:00:00Z") : null },
    ] },
  }, include: { payments: true } });
  return { booking, invoice, payment: invoice.payments[1] };
}

function recordedSender({ outcome = "SENT", throwUnexpected = false } = {}) {
  const calls = [];
  const messages = [];
  return {
    calls, messages,
    send: async (bookingId) => {
      const persisted = await prisma.booking.findUnique({ where: { id: bookingId }, select: { status: true } });
      assert.equal(persisted.status, "CONFIRMED", "sender must observe committed state");
      calls.push(bookingId);
      if (throwUnexpected) throw new Error(`${prefix}_SMTP_PASSWORD_SENTINEL`);
      if (outcome !== "SENT") return { outcome, bookingId };
      return sendBookingConfirmationEmail(bookingId, {
        client: prisma,
        origin: "https://hotel.example",
        transport: { sendMail: async (message) => messages.push(message) },
        log: { info() {}, warn() {}, error() {} },
      });
    },
  };
}

async function cleanup() {
  await prisma.providerEvent.deleteMany({ where: { payment: { invoice: { booking: { bookingCode: { startsWith: prefix } } } } } });
  await prisma.booking.deleteMany({ where: { bookingCode: { startsWith: prefix } } });
  await prisma.room.deleteMany({ where: { id: { in: ids.rooms } } });
  if (ids.roomTypeId) await prisma.roomType.deleteMany({ where: { id: ids.roomTypeId } });
  if (ids.serviceId) await prisma.service.deleteMany({ where: { id: ids.serviceId } });
  await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
  assert.equal(await prisma.booking.count({ where: { bookingCode: { startsWith: prefix } } }), 0);
  assert.equal(await prisma.invoice.count({ where: { invoiceCode: { startsWith: prefix } } }), 0);
  assert.equal(await prisma.providerEvent.count({ where: { payment: { invoice: { booking: { bookingCode: { startsWith: prefix } } } } } }), 0);
  assert.equal(await prisma.room.count({ where: { id: { in: ids.rooms } } }), 0);
  assert.equal(await prisma.roomType.count({ where: { id: ids.roomTypeId ?? -1 } }), 0);
  assert.equal(await prisma.service.count({ where: { id: ids.serviceId ?? -1 } }), 0);
  assert.equal(await prisma.user.count({ where: { id: { in: ids.users } } }), 0);
}

test.after(async () => {
  if (!LIVE) return;
  await cleanup();
  await prisma.$disconnect();
});

liveTest("Phase 15.4 live MySQL proves post-commit email integration and cleanup safety", async () => {
  ids.roomTypeId = (await prisma.roomType.create({ data: {
    name: `${prefix} <b>TYPE</b>`, capacity: 2, basePrice: "10000.50",
    images: { create: [
      { url: "http://localhost/private.jpg", alt: "unsafe" },
      { url: "https://cdn.example.com/phase154-room.jpg", alt: `safe ${prefix}` },
    ] },
  } })).id;
  ids.serviceId = (await prisma.service.create({ data: {
    name: `${prefix} <img onerror=1>`, price: "1000.10", type: "SERVICE",
  } })).id;
  const customer = await createCustomer();

  const explicit = await createFixture({ emailLocale: "EN", customerId: customer.id, email: "   ", label: "EXPLICIT" });
  const explicitSender = recordedSender();
  const explicitResult = await confirmBooking(prisma, explicit.booking.id, { sendConfirmationEmail: explicitSender.send });
  assert.equal(explicitResult.status, "CONFIRMED");
  assert.deepEqual(explicitSender.calls, [explicit.booking.id]);
  assert.equal(explicitSender.messages.length, 1);
  assert.match(explicitSender.messages[0].subject, new RegExp(explicit.booking.bookingCode));
  assert.match(explicitSender.messages[0].subject, /Booking confirmed/);
  assert.match(explicitSender.messages[0].html, /31 Dec 2042/);
  assert.match(explicitSender.messages[0].html, /02 Jan 2043/);
  assert.doesNotMatch(explicitSender.messages[0].html, /<script>|<svg|<img onerror/);
  assert.match(explicitSender.messages[0].html, /https:\/\/cdn\.example\.com\/phase154-room\.jpg/);
  assert.doesNotMatch(explicitSender.messages[0].html, /localhost|unsplash|BK\d+/i);
  for (const forbidden of ["passwordHash", "CREDENTIAL_SENTINEL", "providerTransactionId", "webhookReceivedAt", "emailOutcome", "newlyConfirmed"])
    assert.equal(explicitSender.messages[0].html.includes(forbidden), false);

  const data = await loadBookingConfirmationEmailData(prisma, explicit.booking.id, { origin: "https://hotel.example" });
  assert.equal(data.recipientEmail.endsWith("@example.test"), true);
  assert.equal(data.numberOfNights, 2);
  assert.equal(data.roomSubtotal.toString(), "10000.5");
  assert.equal(data.servicesSubtotal.toString(), "2000.2");
  assert.equal(data.otherChargesSubtotal.toString(), "344.97");
  assert.equal(data.totalAmount.toString(), "12000");
  assert.equal(data.amountPaid.toString(), "12000");
  assert.equal(data.paymentMethod, "CASH");
  assert.match(data.bookingDetailUrl, new RegExp(`/account/bookings/${explicit.booking.id}$`));

  const guestWins = await createFixture({ customerId: customer.id, email: `${prefix.toLowerCase()}_preferred@example.test`, label: "GUEST_WINS" });
  assert.equal((await loadBookingConfirmationEmailData(prisma, guestWins.booking.id)).recipientEmail,
    `${prefix.toLowerCase()}_preferred@example.test`);
  const nullFallback = await createFixture({ customerId: customer.id, email: null, label: "NULL_FALLBACK" });
  assert.equal((await loadBookingConfirmationEmailData(prisma, nullFallback.booking.id)).recipientEmail,
    `${prefix.toLowerCase()}@example.test`);

  const idempotentSender = recordedSender();
  assert.equal((await confirmBooking(prisma, explicit.booking.id, { sendConfirmationEmail: idempotentSender.send })).status, "CONFIRMED");
  assert.equal(idempotentSender.calls.length, 0);

  const terminal = await createFixture({ status: "CANCELLED", label: "TERMINAL" });
  const terminalSender = recordedSender();
  await assert.rejects(confirmBooking(prisma, terminal.booking.id, { sendConfirmationEmail: terminalSender.send }),
    (error) => error.code === "INVALID_BOOKING_STATUS");
  assert.equal(terminalSender.calls.length, 0);

  const rollback = await createFixture({ label: "ROLLBACK" });
  let rollbackSends = 0;
  await assert.rejects((async () => {
    const signal = { newlyConfirmed: false, confirmedBookingId: null };
    await prisma.$transaction(async (tx) => {
      await confirmBookingInTransaction(tx, rollback.booking.id, signal);
      assert.equal(signal.newlyConfirmed, true);
      throw new Error("PHASE154_FORCE_ROLLBACK");
    });
    await dispatchBookingConfirmationEmailIfNeeded(signal, {
      send: async () => { rollbackSends += 1; },
    });
  })(), /PHASE154_FORCE_ROLLBACK/);
  assert.equal(rollbackSends, 0);
  assert.equal((await prisma.booking.findUnique({ where: { id: rollback.booking.id } })).status, "PENDING");

  const concurrent = await createFixture({ label: "CONCURRENT" });
  const concurrentSender = recordedSender();
  const concurrentResults = await Promise.all([
    confirmBooking(prisma, concurrent.booking.id, { sendConfirmationEmail: concurrentSender.send }),
    confirmBooking(prisma, concurrent.booking.id, { sendConfirmationEmail: concurrentSender.send }),
  ]);
  assert.deepEqual(concurrentResults.map(({ status }) => status), ["CONFIRMED", "CONFIRMED"]);
  assert.deepEqual(concurrentSender.calls, [concurrent.booking.id]);

  const manual = await createFixture({ paymentStatus: "PENDING", paymentMethod: "CASH", label: "MANUAL" });
  const manualSender = recordedSender();
  const manualResult = await updatePaymentStatus(prisma, manual.payment.id, "SUCCESS", { sendConfirmationEmail: manualSender.send });
  assert.equal(manualResult.payment.status, "SUCCESS");
  assert.equal((await prisma.booking.findUnique({ where: { id: manual.booking.id } })).status, "CONFIRMED");
  assert.deepEqual(manualSender.calls, [manual.booking.id]);
  assert.equal(Object.hasOwn(manualResult, "newlyConfirmed"), false);

  const manualExisting = await createFixture({ status: "CONFIRMED", paymentStatus: "PENDING", label: "MANUAL_EXISTING" });
  const manualExistingSender = recordedSender();
  await updatePaymentStatus(prisma, manualExisting.payment.id, "SUCCESS", { sendConfirmationEmail: manualExistingSender.send });
  assert.equal(manualExistingSender.calls.length, 0);

  const manualFailed = await createFixture({ paymentStatus: "PENDING", paymentMethod: "CASH", label: "MANUAL_FAILED_SENDER" });
  const manualFailedSender = recordedSender({ outcome: "FAILED" });
  const manualFailedResult = await updatePaymentStatus(prisma, manualFailed.payment.id, "SUCCESS", { sendConfirmationEmail: manualFailedSender.send });
  assert.equal(manualFailedResult.payment.status, "SUCCESS");
  assert.equal((await prisma.booking.findUnique({ where: { id: manualFailed.booking.id } })).status, "CONFIRMED");
  assert.deepEqual(manualFailedSender.calls, [manualFailed.booking.id]);

  const sepay = await createFixture({ paymentStatus: "PENDING", paymentMethod: "TRANSFER", label: "SEPAY" });
  const sepaySender = recordedSender();
  const sepayEvent = { paymentId: sepay.payment.id, providerTransactionId: `${Date.now()}154`, accountNumber: `${prefix}_ACCOUNT`, amount: "12000" };
  const sepayOptions = { expectedAccountNumber: `${prefix}_ACCOUNT`, accountScope: prefix.slice(0, 64), sendConfirmationEmail: sepaySender.send };
  const sepayResult = await reconcileSePayPayment(prisma, sepayEvent, sepayOptions);
  assert.equal(sepayResult.outcome, "PROCESSED");
  assert.equal((await prisma.booking.findUnique({ where: { id: sepay.booking.id } })).status, "CONFIRMED");
  assert.deepEqual(sepaySender.calls, [sepay.booking.id]);
  assert.equal(Object.hasOwn(sepayResult, "newlyConfirmed"), false);
  const replay = await reconcileSePayPayment(prisma, sepayEvent, sepayOptions);
  assert.equal(replay.outcome, "DUPLICATE");
  assert.deepEqual(sepaySender.calls, [sepay.booking.id]);
  assert.equal(await prisma.providerEvent.count({ where: { paymentId: sepay.payment.id } }), 1);

  const sepayExisting = await createFixture({ status: "CONFIRMED", paymentStatus: "PENDING", paymentMethod: "TRANSFER", label: "SEPAY_EXISTING" });
  const sepayExistingSender = recordedSender();
  const sepayExistingResult = await reconcileSePayPayment(prisma, {
    paymentId: sepayExisting.payment.id, providerTransactionId: `${Date.now()}156`,
    accountNumber: `${prefix}_ACCOUNT`, amount: "12000",
  }, { ...sepayOptions, sendConfirmationEmail: sepayExistingSender.send });
  assert.equal(sepayExistingResult.outcome, "PROCESSED");
  assert.equal(sepayExistingSender.calls.length, 0);

  const sepayFailed = await createFixture({ paymentStatus: "PENDING", paymentMethod: "TRANSFER", label: "SEPAY_FAILED_SENDER" });
  const sepayFailedSender = recordedSender({ outcome: "FAILED" });
  const sepayFailedEvent = { paymentId: sepayFailed.payment.id, providerTransactionId: `${Date.now()}155`, accountNumber: `${prefix}_ACCOUNT`, amount: "12000" };
  const sepayFailedResult = await reconcileSePayPayment(prisma, sepayFailedEvent, {
    ...sepayOptions, sendConfirmationEmail: sepayFailedSender.send,
  });
  assert.equal(sepayFailedResult.outcome, "PROCESSED");
  assert.equal((await prisma.payment.findUnique({ where: { id: sepayFailed.payment.id } })).status, "SUCCESS");
  assert.equal((await prisma.booking.findUnique({ where: { id: sepayFailed.booking.id } })).status, "CONFIRMED");
  assert.equal(await prisma.providerEvent.count({ where: { paymentId: sepayFailed.payment.id } }), 1);

  const failed = await createFixture({ label: "FAILED_SENDER" });
  const failedSender = recordedSender({ outcome: "FAILED" });
  assert.equal((await confirmBooking(prisma, failed.booking.id, { sendConfirmationEmail: failedSender.send })).status, "CONFIRMED");
  assert.deepEqual(failedSender.calls, [failed.booking.id]);

  const thrown = await createFixture({ label: "THROWN_SENDER" });
  const thrownSender = recordedSender({ throwUnexpected: true });
  assert.equal((await confirmBooking(prisma, thrown.booking.id, { sendConfirmationEmail: thrownSender.send })).status, "CONFIRMED");
  assert.deepEqual(thrownSender.calls, [thrown.booking.id]);

  const noRecipient = await createFixture({ email: null, customerId: null, label: "NO_RECIPIENT" });
  let transportCalls = 0;
  const noRecipientResult = await confirmBooking(prisma, noRecipient.booking.id, {
    sendConfirmationEmail: (bookingId) => sendBookingConfirmationEmail(bookingId, {
      client: prisma, transport: { sendMail: async () => { transportCalls += 1; } },
      log: { info() {}, warn() {}, error() {} },
    }),
  });
  assert.equal(noRecipientResult.status, "CONFIRMED");
  assert.equal(transportCalls, 0);

  const vi = await createFixture({ label: "VI_DEFAULT" });
  const viSender = recordedSender();
  await confirmBooking(prisma, vi.booking.id, { sendConfirmationEmail: viSender.send });
  assert.match(viSender.messages[0].subject, /Xác nhận đặt phòng/);
});
