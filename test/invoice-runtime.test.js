import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTaxRatesSnapshot,
  calculateInvoiceTaxes,
  calculatePaymentAccounting,
  InvoiceDomainError,
  buildInvoicePromotionSnapshots,
  calculateInvoiceTotals,
  calculateStayNights,
  createBookingInvoice,
  createInvoicePromotionSnapshots,
  createRoomInvoiceItem,
  generateInvoiceCode,
  getSuccessfulPaidAmount,
  getSuccessfulPaidAmountByTypes,
  recalculateInvoice,
} from "../src/services/invoice.service.js";

const fixedPromotion = (overrides = {}) => ({
  id: 7, code: "SUMMER", name: "Summer", discountType: "PERCENTAGE",
  discountValue: "10.00", ...overrides,
});
const money = (value) => value.toFixed(2);

test("invoice codes preserve the Java prefix and add collision-resistant entropy", () => {
  const code = generateInvoiceCode({ now: 1725200000000, entropy: "a1-b2-c3" });
  assert.equal(code, "INV_1725200000000_A1B2C3");
  assert.match(generateInvoiceCode(), /^INV_\d+_[A-F0-9]{12}$/);
  assert.notEqual(generateInvoiceCode(), generateInvoiceCode());
});

test("stay nights use calendar dates and reject zero/reversed ranges", () => {
  assert.equal(calculateStayNights("2026-09-10", "2026-09-11"), 1);
  assert.equal(calculateStayNights("2026-09-10", "2026-09-12"), 2);
  assert.equal(calculateStayNights("2026-03-28T23:30:00+07:00", "2026-03-30T00:15:00+07:00"), 2);
  assert.throws(() => calculateStayNights("2026-09-10", "2026-09-10"), { code: "INVALID_BOOKING_DATE" });
  assert.throws(() => calculateStayNights("2026-02-30", "2026-03-02"), { code: "INVALID_STAY_DATE" });
});

test("ROOM item snapshots quantity, decimal unit price, and total", async () => {
  let args;
  const tx = { invoiceItem: { create: async (value) => { args = value; return { id: 9, ...value.data }; } } };
  const item = await createRoomInvoiceItem(tx, { invoiceId: 2, nights: 3, unitPrice: "100000.15" });
  assert.equal(item.type, "ROOM");
  assert.equal(item.quantity, 3);
  assert.equal(money(item.unitPrice), "100000.15");
  assert.equal(money(item.totalPrice), "300000.45");
  assert.equal(args.data.invoiceId, 2);
});

test("promotion snapshots cover none, manual, automatic, and stacked application", () => {
  assert.deepEqual(buildInvoicePromotionSnapshots({}), []);
  const manual = buildInvoicePromotionSnapshots({ manualPromotion: fixedPromotion(), promotionDiscount: "12.34" });
  assert.equal(manual.length, 1);
  assert.equal(manual[0].promotionCode, "SUMMER");
  assert.equal(money(manual[0].discountAmount), "12.34");

  const automatic = buildInvoicePromotionSnapshots({
    autoPromotion: fixedPromotion({ id: 8, code: null, name: "Auto" }), autoDiscount: "5.67",
  });
  assert.equal(automatic.length, 1);
  assert.equal(automatic[0].promotionCode, null);

  const both = buildInvoicePromotionSnapshots({
    manualPromotion: fixedPromotion(), promotionDiscount: "10.01",
    autoPromotion: fixedPromotion({ id: 8, code: "AUTO", name: "Automatic" }), autoDiscount: "20.02",
  });
  assert.deepEqual(both.map((item) => item.promotionId), [7, 8]);
  assert.deepEqual(both.map((item) => money(item.discountAmount)), ["10.01", "20.02"]);
});

test("snapshot persistence uses the supplied transaction client", async () => {
  let createManyArgs;
  const tx = { invoicePromotion: { createMany: async (args) => { createManyArgs = args; } } };
  const snapshots = await createInvoicePromotionSnapshots(tx, 4, {
    manualPromotion: fixedPromotion(), promotionDiscount: 25,
  });
  assert.equal(snapshots.length, 1);
  assert.equal(createManyArgs.data[0].invoiceId, 4);
  assert.equal(tx.$transaction, undefined);
});

test("successful payment aggregation ignores PENDING/FAILED and supports type filters", () => {
  const payments = [
    { status: "SUCCESS", type: "DEPOSIT", amount: "100.10" },
    { status: "PENDING", type: "ROOM_PAYMENT", amount: "999.99" },
    { status: "FAILED", type: "ROOM_PAYMENT", amount: "888.88" },
    { status: "SUCCESS", type: "ROOM_PAYMENT", amount: "50.20" },
    { status: "SUCCESS", type: "REFUND", amount: "10.00" },
  ];
  assert.equal(money(getSuccessfulPaidAmount(payments)), "150.30");
  assert.equal(money(getSuccessfulPaidAmountByTypes(payments, ["DEPOSIT", "ROOM_PAYMENT"])), "150.30");
  assert.equal(money(getSuccessfulPaidAmountByTypes(payments, ["REFUND"])), "10.00");
});

test("default SUCCESS aggregation excludes REFUND from received money", () => {
  const paid = getSuccessfulPaidAmount([{ status: "SUCCESS", type: "REFUND", amount: "42.25" }]);
  assert.equal(money(paid), "0.00");
});

test("refund-safe accounting separates gross, refunded, reserved, and net values", () => {
  const accounting = calculatePaymentAccounting([
    { status: "SUCCESS", type: "DEPOSIT", amount: "0.10" },
    { status: "SUCCESS", type: "ROOM_PAYMENT", amount: "0.20" },
    { status: "SUCCESS", type: "SERVICE_PAYMENT", amount: "0.30" },
    { status: "SUCCESS", type: "REFUND", amount: "0.15" },
    { status: "PENDING", type: "REFUND", amount: "0.05" },
    { status: "FAILED", type: "REFUND", amount: "99.00" },
  ]);
  assert.equal(money(accounting.grossCollected), "0.60");
  assert.equal(money(accounting.refundedAmount), "0.15");
  assert.equal(money(accounting.reservedRefund), "0.05");
  assert.equal(money(accounting.netPaid), "0.45");
});

test("fully paid Invoice remains settled after successful and pending refunds", () => {
  const totals = calculateInvoiceTotals({
    items: [{ quantity: 1, unitPrice: "1000.00" }],
    payments: [
      { status: "SUCCESS", type: "ROOM_PAYMENT", amount: "1000.00" },
      { status: "SUCCESS", type: "REFUND", amount: "300.00" },
      { status: "PENDING", type: "REFUND", amount: "200.00" },
    ],
  });
  assert.equal(money(totals.grossCollected), "1000.00");
  assert.equal(money(totals.successfulPaidAmount), "1000.00");
  assert.equal(money(totals.refundedAmount), "300.00");
  assert.equal(money(totals.reservedRefund), "200.00");
  assert.equal(money(totals.netPaid), "700.00");
  assert.equal(money(totals.remainingAmount), "0.00");
});

test("invoice totals include all item types with decimal precision", () => {
  const totals = calculateInvoiceTotals({
    items: [
      { type: "ROOM", quantity: 2, unitPrice: "100.10" },
      { type: "SERVICE", quantity: 3, unitPrice: "0.20" },
      { type: "FEE", quantity: 1, unitPrice: "5.05" },
      { type: "TAX", quantity: 1, unitPrice: "1.01" },
    ],
    discountAmount: "10.11",
    payments: [{ status: "SUCCESS", type: "DEPOSIT", amount: "50.50" }],
  });
  assert.equal(money(totals.subtotal), "206.86");
  assert.equal(money(totals.payableAmount), "196.75");
  assert.equal(money(totals.successfulPaidAmount), "50.50");
  assert.equal(money(totals.remainingAmount), "146.25");
});

test("invoice totals support no discount/payment and never return negative remaining", () => {
  const untouched = calculateInvoiceTotals({ items: [{ quantity: 1, unitPrice: "12.34" }] });
  assert.equal(money(untouched.remainingAmount), "12.34");
  const overpaid = calculateInvoiceTotals({
    items: [{ quantity: 1, unitPrice: "12.34" }], discountAmount: "2.34",
    payments: [{ status: "SUCCESS", type: "ROOM_PAYMENT", amount: "100.00" }],
  });
  assert.equal(money(overpaid.remainingAmount), "0.00");
});

function bookingInvoiceTx() {
  const calls = [];
  return {
    calls,
    invoice: { create: async (args) => { calls.push(["invoice", args]); return { id: 3, ...args.data }; } },
    invoiceItem: { create: async (args) => { calls.push(["item", args]); return { id: 4, ...args.data }; } },
    invoicePromotion: { createMany: async (args) => { calls.push(["snapshots", args]); return { count: args.data.length }; } },
  };
}

test("Booking Invoice helper creates PENDING Invoice, ROOM item, then snapshots", async () => {
  const tx = bookingInvoiceTx();
  const result = await createBookingInvoice(tx, {
    bookingId: 1, nights: 2, roomBasePrice: "100.10", invoiceCode: "INV_TEST",
    issuedAt: new Date("2026-09-02T00:00:00.000Z"), roomDescription: "Room charge",
    pricing: {
      subtotal: "200.20", totalDiscount: "20.02", finalTotal: "180.18",
      manualPromotion: fixedPromotion(), promotionDiscount: "20.02",
    },
  });
  assert.deepEqual(tx.calls.map(([name]) => name), ["invoice", "item", "snapshots"]);
  assert.equal(result.invoice.status, "PENDING");
  assert.equal(money(result.invoice.subtotal), "200.20");
  assert.equal(money(result.invoice.discountAmount), "20.02");
  assert.equal(money(result.invoice.remainingAmount), "180.18");
  assert.equal(result.roomItem.type, "ROOM");
  assert.equal(result.promotionSnapshots.length, 1);
  assert.equal(tx.$transaction, undefined);
});

test("Booking Invoice helper rejects inconsistent pricing and maps code collisions", async () => {
  const tx = bookingInvoiceTx();
  await assert.rejects(() => createBookingInvoice(tx, {
    bookingId: 1, nights: 2, roomBasePrice: 100, invoiceCode: "INV_BAD",
    pricing: { subtotal: 300, totalDiscount: 0, finalTotal: 300 },
  }), { code: "INCONSISTENT_PRICING_RESULT" });

  const collisionTx = bookingInvoiceTx();
  collisionTx.invoice.create = async () => { const error = new Error("unique"); error.code = "P2002"; throw error; };
  await assert.rejects(() => createBookingInvoice(collisionTx, {
    bookingId: 1, nights: 1, roomBasePrice: 100, invoiceCode: "INV_DUP",
    pricing: { subtotal: 100, totalDiscount: 0, finalTotal: 100 },
  }), (error) => error instanceof InvoiceDomainError && error.code === "INVOICE_CODE_CONFLICT");
});

test("recalculation reads items/payments and updates through the same client", async () => {
  const calls = [];
  const tx = {
    invoice: {
      findUnique: async (args) => {
        calls.push(["find", args]);
        return {
          id: 11, discountAmount: "5.00",
          items: [{ quantity: 2, unitPrice: "20.25" }],
          payments: [{ status: "SUCCESS", type: "ROOM_PAYMENT", amount: "10.00" }],
        };
      },
      update: async (args) => { calls.push(["update", args]); return { id: 11, ...args.data }; },
    },
  };
  const result = await recalculateInvoice(tx, 11);
  assert.deepEqual(calls.map(([name]) => name), ["find", "update"]);
  assert.equal(money(result.subtotal), "40.50");
  assert.equal(money(result.remainingAmount), "25.50");
  assert.equal(money(calls[1][1].data.paidAmount), "10.00");
  assert.equal(tx.$transaction, undefined);
});

test("recalculation preserves terminal Invoice status and paidAt", async () => {
  for (const status of ["DONE", "CANCELLED"]) {
    const paidAt = new Date("2026-09-03T01:00:00.000Z");
    let updateArgs;
    const tx = {
      invoice: {
        findUnique: async () => ({
          id: 12, status, paidAt, discountAmount: "0.00",
          items: [{ quantity: 1, unitPrice: "1000.00" }],
          payments: [
            { status: "SUCCESS", type: "ROOM_PAYMENT", amount: "1000.00" },
            { status: "SUCCESS", type: "REFUND", amount: "300.00" },
          ],
        }),
        update: async (args) => {
          updateArgs = args;
          return { id: 12, status, paidAt, ...args.data };
        },
      },
    };

    const result = await recalculateInvoice(tx, 12);
    assert.equal(result.invoice.status, status);
    assert.equal(result.invoice.paidAt, paidAt);
    assert.equal(Object.hasOwn(updateArgs.data, "status"), false);
    assert.equal(Object.hasOwn(updateArgs.data, "paidAt"), false);
    assert.equal(money(updateArgs.data.paidAmount), "1000.00");
    assert.equal(money(updateArgs.data.remainingAmount), "0.00");
  }
});

test("service charge and VAT follow the invoice's tax rate snapshot", () => {
  const rates = buildTaxRatesSnapshot({ serviceChargePercent: 5, vatPercent: 8, vatBase: "AMOUNT_PLUS_SERVICE", roundingUnit: 10 });
  const taxes = calculateInvoiceTaxes("1000000", rates);
  assert.equal(taxes.serviceCharge.toString(), "50000");
  assert.equal(taxes.taxAmount.toString(), "84000");
  assert.equal(taxes.total.toString(), "1134000");
  const vatOnAmount = calculateInvoiceTaxes("1000000", { ...rates, vatBase: "AMOUNT" });
  assert.equal(vatOnAmount.taxAmount.toString(), "80000");
  assert.equal(calculateInvoiceTaxes("1000000", null).total.toString(), "1000000");

  const totals = calculateInvoiceTotals({
    items: [{ quantity: 2, unitPrice: "600000" }],
    discountAmount: "200000",
    payments: [{ type: "ROOM_PAYMENT", status: "SUCCESS", amount: "500000" }],
    taxRates: rates,
  });
  assert.equal(totals.netAmount.toString(), "1000000");
  assert.equal(totals.payableAmount.toString(), "1134000");
  assert.equal(totals.remainingAmount.toString(), "634000");
});

test("compensation items are charged without service charge and VAT", () => {
  const rates = buildTaxRatesSnapshot({ serviceChargePercent: 5, vatPercent: 8, vatBase: "AMOUNT_PLUS_SERVICE", roundingUnit: 10 });
  const totals = calculateInvoiceTotals({
    items: [
      { quantity: 1, unitPrice: "1000000" },
      { quantity: 1, unitPrice: "300000", taxExempt: true },
    ],
    taxRates: rates,
  });
  assert.equal(totals.exemptAmount.toString(), "300000");
  assert.equal(totals.serviceCharge.toString(), "50000");
  assert.equal(totals.taxAmount.toString(), "84000");
  assert.equal(totals.payableAmount.toString(), "1434000");
});
