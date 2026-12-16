import assert from "node:assert/strict";
import test from "node:test";
import { cashierRouter } from "../src/routes/cashier.routes.js";
import {
  businessDay,
  closeCashierShift,
  getCashierDay,
  issueEInvoice,
  lookupCashierBooking,
  parseEInvoice,
  transactionState,
} from "../src/services/cashier.service.js";

const NOW = new Date("2026-12-12T05:00:00.000Z"); // 12:00 in Da Nang
const at = (hhmm) => new Date(`2026-12-12T${hhmm}:00.000+07:00`);
const booking = { id: 9, bookingCode: "DS2612103", fullName: "Hoàng Ngọc Lan", status: "CHECKED_IN", room: { name: "304" } };
const pay = (id, overrides) => ({
  id, type: "ROOM_PAYMENT", method: "CASH", amount: 100, status: "SUCCESS", paidAt: at("09:00"), createdAt: at("08:59"),
  refundReason: null, refundProcessingStatus: null, originalPaymentId: null,
  invoice: { id: 1, invoiceCode: "HD-1", booking }, ...overrides,
});

function fakeClient({ payments = [], invoices = [], settings = null, lastClose = null, bookings = [], eInvoices = [] } = {}) {
  const calls = [];
  const client = {
    calls,
    payment: { findMany: async (args) => { calls.push(["payment.findMany", args]); return payments; } },
    invoice: {
      findMany: async () => invoices,
      count: async () => 3,
      findUnique: async ({ where }) => invoices.find((i) => i.id === where.id) ?? null,
    },
    setting: { findUnique: async () => (settings ? { key: "payment", value: settings } : null) },
    cashierShiftClose: {
      findFirst: async () => lastClose,
      create: async ({ data }) => { calls.push(["close.create", data]); return { id: 1, closedAt: NOW, ...data }; },
    },
    booking: { findMany: async () => bookings },
    eInvoice: {
      findFirst: async () => eInvoices.at(-1) ?? null,
      create: async ({ data }) => { calls.push(["einvoice.create", data]); return { id: 5, issuedAt: NOW, ...data }; },
    },
    $transaction: async (fn) => fn(client),
  };
  return client;
}

test("business day uses hotel time", () => {
  const day = businessDay(undefined, new Date("2026-12-12T18:30:00.000Z"));
  assert.equal(day.date, "2026-12-13");
  assert.equal(day.start.toISOString(), "2026-12-12T17:00:00.000Z");
  assert.throws(() => businessDay("2026-02-30"), /not valid/);
  assert.throws(() => businessDay("12/12/2026"), /YYYY-MM-DD/);
});

test("transaction states match the cashier wording", () => {
  assert.equal(transactionState({ type: "ROOM_PAYMENT", status: "SUCCESS", method: "CASH" }), "PAID");
  assert.equal(transactionState({ type: "DEPOSIT", status: "SUCCESS", method: "CASH" }), "DEPOSIT");
  assert.equal(transactionState({ type: "ROOM_PAYMENT", status: "PENDING", method: "TRANSFER" }), "AWAITING_RECONCILIATION");
  assert.equal(transactionState({ type: "REFUND", status: "PENDING", method: "TRANSFER" }), "REFUND_PENDING");
  assert.equal(transactionState({ type: "REFUND", status: "SUCCESS", method: "CASH" }), "REFUNDED");
});

test("day summary totals collections by method, debts and the cash drawer", async () => {
  const client = fakeClient({
    settings: { cashFloat: 5_000_000, allowedCashVariance: 0 },
    payments: [
      pay(1, { method: "TRANSFER", amount: 8_500_000 }),
      pay(2, { method: "CARD", amount: 11_800_000 }),
      pay(3, { method: "CASH", amount: 2_150_000, type: "DEPOSIT" }),
      pay(4, { method: "TRANSFER", amount: 2_300_000, status: "PENDING", paidAt: null }),
      pay(5, { method: "CASH", amount: 500_000, type: "REFUND", originalPaymentId: 3 }),
    ],
    invoices: [{
      id: 2, invoiceCode: "HD-2", remainingAmount: 1_200_000,
      booking: { id: 3, bookingCode: "DS1", fullName: "Lan", status: "CHECKED_IN", checkOut: new Date("2026-12-12T05:00:00.000Z"), room: { name: "304" } },
    }],
  });
  const day = await getCashierDay({ date: "2026-12-12" }, { client, now: NOW });
  assert.deepEqual(day.collected, { amount: 22_450_000, count: 3 });
  assert.deepEqual(day.byMethod.TRANSFER, { amount: 8_500_000, count: 1, pending: 1 });
  assert.deepEqual(day.byMethod.CARD, { amount: 11_800_000, count: 1, pending: 0 });
  assert.deepEqual(day.drawer, { openingCash: 5_000_000, cashIn: 2_150_000, cashOut: 500_000, expectedCash: 6_650_000 });
  assert.deepEqual(day.outstanding, { amount: 1_200_000, count: 1 });
  assert.equal(day.debts[0].checkOutToday, true);
  assert.deepEqual(day.counts, { transactions: 4, invoices: 3, refunds: 1 });
  assert.equal(day.transactions.find((t) => t.id === 4).state, "AWAITING_RECONCILIATION");
  assert.equal(day.shiftClose, null);
});

test("closing the shift needs a note when the count is off", async () => {
  const client = fakeClient({ settings: { cashFloat: 5_000_000, allowedCashVariance: 10_000 }, payments: [pay(1, { amount: 2_150_000 })] });
  await assert.rejects(closeCashierShift({ date: "2026-12-12", countedCash: 7_000_000 }, { client, now: NOW }), (error) => {
    assert.equal(error.code, "CASH_VARIANCE_NOTE_REQUIRED");
    assert.deepEqual(error.details, { expectedCash: 7_150_000, difference: -150_000 });
    return true;
  });
  const ok = await closeCashierShift({ date: "2026-12-12", countedCash: 7_145_000 }, { client, now: NOW, userId: 4 });
  assert.equal(ok.difference, -5_000);
  assert.equal(client.calls.find(([name]) => name === "close.create")[1].closedById, 4);
  await assert.rejects(closeCashierShift({ countedCash: -1 }, { client, now: NOW }), /non-negative/);
});

test("lookup lists what is owed and how much of each payment can still be refunded", async () => {
  const client = fakeClient({
    bookings: [{
      id: 7, bookingCode: "DS2612088", fullName: "Phạm Thu Trang", status: "CANCELLED", room: { name: "105" },
      invoice: {
        id: 11, invoiceCode: "HD-11", status: "CANCELLED", subtotal: 2_400_000, discountAmount: 0, tax: 0, paidAmount: 1_200_000, remainingAmount: 0, eInvoice: null,
        payments: [
          { id: 30, type: "DEPOSIT", method: "TRANSFER", amount: 1_200_000, status: "SUCCESS", originalPaymentId: null, paidAt: NOW },
          { id: 31, type: "REFUND", method: "TRANSFER", amount: 200_000, status: "PENDING", originalPaymentId: 30, paidAt: null },
          { id: 32, type: "ROOM_PAYMENT", method: "CARD", amount: 500_000, status: "SUCCESS", originalPaymentId: null, paidAt: NOW },
        ],
      },
    }],
  });
  const [found] = await lookupCashierBooking({ q: "DS2612088" }, { client });
  assert.equal(found.total, 2_400_000);
  assert.deepEqual(found.refundablePayments.map((p) => [p.id, p.refundable]), [[30, 1_000_000]]);
  await assert.rejects(lookupCashierBooking({ q: "DS" }, { client }), /at least 3/);
});

test("VAT invoice: company needs tax code, name and address; numbers are sequential", async () => {
  assert.throws(() => parseEInvoice({ invoiceId: 1, buyerType: "COMPANY", buyerName: "A", address: "B" }), /taxCode/);
  assert.throws(() => parseEInvoice({ invoiceId: 1, buyerType: "OTHER" }), /buyerType/);
  const client = fakeClient({
    invoices: [{ id: 1, status: "DONE", subtotal: 4_037_040, discountAmount: 0, tax: 0, booking: { fullName: "Lê Văn Hùng" }, eInvoice: null }],
    eInvoices: [{ number: "0001244" }],
  });
  const issued = await issueEInvoice(
    { invoiceId: 1, buyerType: "COMPANY", buyerName: "Công ty TNHH Biển Xanh", taxCode: "0401 234 567", address: "22 Bạch Đằng", email: "KeToan@bienxanh.vn" },
    { client, userId: 2 },
  );
  assert.equal(issued.number, "0001245");
  assert.equal(issued.taxCode, "0401234567");
  assert.equal(issued.email, "ketoan@bienxanh.vn");
  assert.equal(issued.amount, 4_037_040);
  const personal = await issueEInvoice({ invoiceId: 1, buyerType: "PERSONAL" }, { client: fakeClient({ invoices: [{ id: 1, status: "DONE", subtotal: 10, discountAmount: 0, tax: 0, booking: { fullName: "Lê Văn Hùng" }, eInvoice: null }] }) });
  assert.equal(personal.buyerName, "Lê Văn Hùng");
  assert.equal(personal.number, "0000001");
  await assert.rejects(
    issueEInvoice({ invoiceId: 1, buyerType: "PERSONAL" }, { client: fakeClient({ invoices: [{ id: 1, status: "DONE", subtotal: 1, discountAmount: 0, tax: 0, booking: { fullName: "x" }, eInvoice: { id: 1 } }] }) }),
    (error) => error.code === "E_INVOICE_EXISTS",
  );
});

test("cashier routes", () => {
  const routes = cashierRouter.stack.map((layer) => `${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path}`);
  assert.deepEqual(routes, ["GET /", "GET /lookup", "POST /shift-close", "POST /e-invoices"]);
});
