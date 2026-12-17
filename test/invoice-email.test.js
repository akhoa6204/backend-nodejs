import assert from "node:assert/strict";
import test from "node:test";
import { renderInvoiceEmail } from "../src/integrations/mail/invoice-email.js";
import { emailInvoice } from "../src/services/invoice-email.service.js";

const d = (value) => new Date(`${value}T00:00:00+07:00`);
const invoiceRow = (overrides = {}) => ({
  id: 7, invoiceCode: "HD0007", status: "DONE", issuedAt: d("2026-12-10"), paidAt: null,
  discountAmount: 100000, tax: 84000, serviceCharge: 50000,
  taxRates: { serviceChargePercent: 5, vatPercent: 8, vatBase: "AMOUNT_PLUS_SERVICE", roundingUnit: 10 },
  items: [{ id: 1, type: "ROOM", description: null, quantity: 2, unitPrice: 550000, service: null }],
  payments: [{ type: "ROOM_PAYMENT", status: "SUCCESS", amount: 1134000 }],
  eInvoice: null,
  booking: { id: 3, bookingCode: "BK3", fullName: "Nguyễn <An>", phone: "0900000000", email: "an@example.com", checkIn: d("2026-12-10"), checkOut: d("2026-12-12"), room: { name: "301", roomType: { name: "Deluxe" } } },
  ...overrides,
});
const client = (row) => ({
  invoice: { findUnique: async () => row },
  setting: { findMany: async () => [] },
  user: { findUnique: async () => null },
});

test("invoice email lists lines, service charge, VAT and escapes guest text", async () => {
  const sent = [];
  const result = await emailInvoice(7, {}, { client: client(invoiceRow()), transport: { sendMail: async (mail) => sent.push(mail) } });
  assert.equal(result.to, "an@example.com");
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /HD0007/);
  assert.match(sent[0].html, /Phí phục vụ \(5%\)/);
  assert.match(sent[0].html, /Thuế VAT \(8%\)/);
  assert.match(sent[0].html, /1\.134\.000 đ/);
  assert.match(sent[0].html, /Nguyễn &lt;An&gt;/);
});

test("an explicit address overrides the booking email and is validated", async () => {
  const sent = [];
  const transport = { sendMail: async (mail) => sent.push(mail) };
  const result = await emailInvoice(7, { to: "ketoan@congty.vn" }, { client: client(invoiceRow()), transport });
  assert.equal(result.to, "ketoan@congty.vn");
  assert.equal(sent[0].to, "ketoan@congty.vn");
  await assert.rejects(emailInvoice(7, { to: "not-an-email" }, { client: client(invoiceRow()), transport }), { code: "INVALID_EMAIL" });
});

test("a booking without email needs an address, and cancelled invoices are refused", async () => {
  const transport = { sendMail: async () => {} };
  const noEmail = invoiceRow({ booking: { ...invoiceRow().booking, email: null } });
  await assert.rejects(emailInvoice(7, {}, { client: client(noEmail), transport }), { code: "EMAIL_REQUIRED" });
  await assert.rejects(emailInvoice(7, {}, { client: client(invoiceRow({ status: "CANCELLED" })), transport }), { code: "INVOICE_CANCELLED" });
});

test("a mail failure is reported as a send error", async () => {
  const transport = { sendMail: async () => { throw new Error("smtp down"); } };
  await assert.rejects(emailInvoice(7, {}, { client: client(invoiceRow()), transport }), { code: "EMAIL_SEND_FAILED", status: 502 });
});

test("renderInvoiceEmail hides zero rows", () => {
  const { html } = renderInvoiceEmail({
    hotel: { name: "Diamond Sea Hotel", address: "Đà Nẵng", phone: "1", email: "b@x.vn" },
    invoice: { code: "HD1" }, guest: { name: "B" },
    booking: { code: "BK1", room: null, roomType: "Deluxe", checkIn: "2026-12-01", checkOut: "2026-12-02", nights: 1 },
    lines: [], money: { subtotal: 1, discount: 0, serviceCharge: 0, tax: 0, total: 1, paid: 0, refunded: 0, remaining: 1 },
  });
  assert.doesNotMatch(html, /Phí phục vụ|Thuế VAT|Giảm giá|Đã hoàn/);
});
