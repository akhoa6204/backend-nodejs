import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Prisma } from "@prisma/client";

import {
  BOOKING_CONFIRMATION_EMAIL_SELECT,
  buildBookingConfirmationEmailData,
  buildSafeBookingDetailUrl,
  escapeHtml,
  loadBookingConfirmationEmailData,
  formatEmailMoney,
  renderBookingConfirmationEmail,
  selectSafeRoomImage,
  sendBookingConfirmationEmail,
} from "../src/integrations/mail/booking-confirmation-email.js";

const D = (value) => new Prisma.Decimal(value);

function fixture(overrides = {}) {
  return {
    id: 260,
    bookingCode: "DS-REAL-260",
    email: " guest@example.com ",
    emailLocale: "VI",
    fullName: "Nguyễn Văn A",
    phone: "0900000000",
    checkIn: new Date("2026-09-01T00:00:00.000Z"),
    checkOut: new Date("2026-09-03T00:00:00.000Z"),
    status: "CONFIRMED",
    customer: { user: { email: "customer@example.com" } },
    room: {
      name: "1201",
      roomType: {
        name: "Deluxe Sea View",
        images: [
          { id: 1, url: "http://localhost/private.jpg", alt: "unsafe" },
          { id: 2, url: "https://cdn.example.com/room.jpg", alt: "Sea view" },
        ],
      },
    },
    invoice: {
      subtotal: D("20500.00"),
      discountAmount: D("600.00"),
      items: [
        { type: "ROOM", quantity: 2, unitPrice: D("10000.50"), service: null },
        { type: "SERVICE", quantity: 2, unitPrice: D("123.45"), service: { name: "Breakfast" } },
      ],
      invoicePromotions: [
        { promotionName: " Autumn " }, { promotionName: "Autumn" }, { promotionName: "VIP" },
      ],
      payments: [
        { amount: D("10000"), method: "CASH", status: "SUCCESS", paidAt: null },
        { amount: D("9900"), method: "TRANSFER", status: "SUCCESS", paidAt: new Date("2026-09-01T10:00:00Z") },
        { amount: D("999"), method: "CARD", status: "PENDING", paidAt: new Date("2026-09-02T10:00:00Z") },
      ],
    },
    ...overrides,
  };
}

test("projection is explicit and excludes credentials and legacy/provider identity", () => {
  assert.deepEqual(BOOKING_CONFIRMATION_EMAIL_SELECT.customer, {
    select: { user: { select: { email: true } } },
  });
  const serialized = JSON.stringify(BOOKING_CONFIRMATION_EMAIL_SELECT);
  for (const forbidden of ["passwordHash", "resetToken", "providerTransactionId", "webhookReceivedAt", "ProviderEvent"])
    assert.equal(serialized.includes(forbidden), false);
});

test("authoritative projection computes Java accounting and latest successful payment", () => {
  const data = buildBookingConfirmationEmailData(fixture(), { origin: "https://hotel.example/app/" });
  assert.equal(data.recipientEmail, "guest@example.com");
  assert.equal(data.numberOfNights, 2);
  assert.equal(data.roomSubtotal.toString(), "20001");
  assert.equal(data.servicesSubtotal.toString(), "246.9");
  assert.equal(data.otherChargesSubtotal.toString(), "252.1");
  assert.equal(data.discountAmount.toString(), "600");
  assert.equal(data.totalAmount.toString(), "19900");
  assert.equal(data.amountPaid.toString(), "19900");
  assert.equal(data.paymentMethod, "TRANSFER");
  assert.equal(data.paymentStatus, "SUCCESS");
  assert.equal(data.promotionName, "Autumn, VIP");
  assert.equal(data.bookingDetailUrl, "https://hotel.example/app/account/bookings/260");
});

test("accounting floors negative residual/total and money rendering never leaks Decimal internals", () => {
  const value = fixture();
  value.invoice.subtotal = D("100");
  value.invoice.discountAmount = D("150");
  value.invoice.items = [{ type: "ROOM", quantity: 2, unitPrice: D("100"), service: null }];
  value.invoice.payments = [
    { amount: D("1.10"), method: "CASH", status: "SUCCESS", paidAt: null },
    { amount: D("500"), method: "CARD", status: "FAILED", paidAt: new Date() },
  ];
  const data = buildBookingConfirmationEmailData(value);
  assert.equal(data.otherChargesSubtotal.toString(), "0");
  assert.equal(data.totalAmount.toString(), "0");
  assert.equal(data.amountPaid.toString(), "1.1");
  assert.equal(data.paymentMethod, "CASH");
  for (const amount of ["0", "0.10", "10000.50", "12345.67"]) {
    const rendered = formatEmailMoney(D(amount));
    assert.doesNotMatch(rendered, /\[object Object\]|NaN|Infinity/);
    assert.match(rendered, /VND$/);
  }
});

test("recipient precedence, fallback, skip value, and VI locale default match Java", () => {
  const fallback = buildBookingConfirmationEmailData(fixture({ email: "   ", emailLocale: null }));
  assert.equal(fallback.recipientEmail, "customer@example.com");
  assert.equal(fallback.locale, "VI");
  const absent = buildBookingConfirmationEmailData(fixture({ email: null, customer: null }));
  assert.equal(absent.recipientEmail, null);
  assert.equal(buildBookingConfirmationEmailData(fixture({ emailLocale: "EN" })).locale, "EN");
});

test("image and customer CTA policies reject unsafe, local and unowned URLs", () => {
  assert.deepEqual(selectSafeRoomImage(fixture().room.roomType.images), {
    url: "https://cdn.example.com/room.jpg", alt: "Sea view",
  });
  for (const url of ["javascript:alert(1)", "http://127.0.0.1/a", "http://192.168.1.2/a", "http://[::1]/a", "https://x.example/a.gif", "https://giphy.com/a"])
    assert.equal(selectSafeRoomImage([{ url, alt: "room" }]), null);
  assert.equal(buildSafeBookingDetailUrl("https://hotel.example", fixture({ customer: null })), null);
  assert.equal(buildSafeBookingDetailUrl("http://localhost:3000", fixture()), null);
});

test("VI and EN render actual booking code, stable dates, escaped dynamic data and no fabricated/PDF content", () => {
  const malicious = fixture({
    bookingCode: "REAL<&260",
    fullName: "<script>alert(1)</script>",
    room: {
      name: "<img src=x onerror=1>",
      roomType: { name: "Suite & Spa", images: [{ id: 1, url: "https://cdn.example.com/a.jpg?x=1&y=2", alt: "\" onerror=\"bad" }] },
    },
  });
  malicious.invoice.items[1].service.name = "Massage <b>VIP</b>";
  malicious.invoice.invoicePromotions = [{ promotionName: "<svg/onload=1>" }];
  const vi = renderBookingConfirmationEmail(buildBookingConfirmationEmailData(malicious));
  assert.match(vi.subject, /REAL<&260/);
  assert.match(vi.html, /REAL&lt;&amp;260/);
  assert.match(vi.html, /01\/09\/2026/);
  assert.doesNotMatch(vi.html, /<script>|<img src=x|<b>VIP|<svg/);
  assert.match(vi.html, /&quot; onerror=&quot;bad/);
  for (const stale of ["BK260", "Skyline", "unsplash", "attachment", "pdf"])
    assert.equal(vi.html.toLowerCase().includes(stale.toLowerCase()), false);
  const en = renderBookingConfirmationEmail(buildBookingConfirmationEmailData(fixture({ emailLocale: "EN" })));
  assert.match(en.html, /01 Sep 2026/);
  assert.match(en.subject, /Booking confirmed/);
  assert.equal(escapeHtml("<&>\"'"), "&lt;&amp;&gt;&quot;&#39;");
});

test("loader uses only the authoritative select", async () => {
  let args;
  const client = { booking: { findUnique: async (value) => { args = value; return fixture(); } } };
  const result = await loadBookingConfirmationEmailData(client, 260);
  assert.equal(result.bookingId, 260);
  assert.deepEqual(args, { where: { id: 260 }, select: BOOKING_CONFIRMATION_EMAIL_SELECT });
});

test("sender is injectable, sends HTML without attachment, skips no recipient and fails best-effort", async () => {
  const sent = [];
  const logs = [];
  const log = Object.fromEntries(["info", "warn", "error"].map((level) => [level, (...args) => logs.push([level, ...args])]));
  const clientFor = (value) => ({ booking: { findUnique: async () => value } });
  assert.equal((await sendBookingConfirmationEmail(260, {
    client: clientFor(fixture()), transport: { sendMail: async (mail) => sent.push(mail) }, log,
  })).outcome, "SENT");
  assert.equal(sent.length, 1);
  assert.equal(Object.hasOwn(sent[0], "attachments"), false);
  assert.equal((await sendBookingConfirmationEmail(260, {
    client: clientFor(fixture({ email: null, customer: null })), transport: { sendMail: async () => assert.fail() }, log,
  })).outcome, "SKIPPED_NO_RECIPIENT");
  assert.equal((await sendBookingConfirmationEmail(260, {
    client: clientFor(fixture()), transport: { sendMail: async () => { throw Object.assign(new Error("SMTP secret detail"), { code: "ECONN" }); } }, log,
  })).outcome, "FAILED");
  assert.equal((await sendBookingConfirmationEmail(260, {
    client: { booking: { findUnique: async () => { throw new Error("DB secret detail"); } } }, transport: {}, log,
  })).outcome, "FAILED");
  const logText = JSON.stringify(logs);
  assert.equal(logText.includes("guest@example.com"), false);
  assert.equal(logText.includes("SMTP secret detail"), false);
  assert.equal(logText.includes("DB secret detail"), false);
});

test("runtime owners use the post-commit dispatcher without direct sender calls in controllers", async () => {
  for (const path of [
    "src/services/booking/confirm.service.js",
    "src/services/payment/payment.service.js",
    "src/services/payment/reconciliation.service.js",
  ]) {
    const source = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
    assert.equal(source.includes("dispatchBookingConfirmationEmailIfNeeded"), true, path);
    assert.equal(source.includes("sendBookingConfirmationEmail("), false, path);
  }
  for (const path of [
    "src/controllers/booking.controller.js",
    "src/controllers/payment-admin.controller.js",
    "src/controllers/sepay-webhook.controller.js",
  ]) {
    const source = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
    assert.equal(source.includes("BookingConfirmationEmail"), false, path);
  }
});
