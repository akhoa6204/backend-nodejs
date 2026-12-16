import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  calculateOriginalPaymentRefundableBalance,
  calculateRefundBalances,
  lockRefundCreationRows,
  RefundDomainError,
  validateRefundCreation,
} from "../src/services/payment/refund.service.js";

const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
const migration = await readFile(
  new URL("../prisma/migrations/20260903160000_refund_domain_foundation/migration.sql", import.meta.url),
  "utf8",
);

const original = {
  id: 7,
  invoiceId: 3,
  type: "ROOM_PAYMENT",
  status: "SUCCESS",
  amount: "1000.00",
};

function payment(type, status, amount, originalPaymentId = null) {
  return { type, status, amount, originalPaymentId };
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => error instanceof RefundDomainError && error.code === code);
}

test("Prisma Payment has named self relation, creator relation, and focused indexes", () => {
  assert.match(schema, /originalPaymentId\s+Int\?\s+@map\("original_payment_id"\)/);
  assert.match(schema, /originalPayment\s+Payment\?\s+@relation\("PaymentRefunds"/);
  assert.match(schema, /refunds\s+Payment\[\]\s+@relation\("PaymentRefunds"\)/);
  assert.match(schema, /refundReason\s+String\?\s+@map\("refund_reason"\)\s+@db\.Text/);
  assert.match(schema, /createdBy\s+User\?\s+@relation\("PaymentCreatedBy"/);
  assert.match(schema, /createdPayments\s+Payment\[\]\s+@relation\("PaymentCreatedBy"\)/);
  assert.match(schema, /@@index\(\[originalPaymentId, status\]\)/);
  assert.match(schema, /@@index\(\[createdByUserId\]\)/);
});

test("migration is additive and never fabricates refund metadata", () => {
  for (const column of ["original_payment_id", "refund_reason", "created_by_user_id"])
    assert.equal(migration.includes(`ADD COLUMN \`${column}\``), true);
  assert.match(migration, /FOREIGN KEY \(`original_payment_id`\) REFERENCES `Payment`/);
  assert.match(migration, /FOREIGN KEY \(`created_by_user_id`\) REFERENCES `User`/);
  assert.doesNotMatch(migration, /^\s*(UPDATE|DELETE|DROP)\b/im);
  assert.doesNotMatch(migration, /NOT NULL/i);
});

test("gross collection excludes refunds and non-successful collection attempts", () => {
  const balances = calculateRefundBalances([
    payment("DEPOSIT", "SUCCESS", "100.10"),
    payment("ROOM_PAYMENT", "SUCCESS", "200.20"),
    payment("SERVICE_PAYMENT", "PENDING", "999.00"),
    payment("REFUND", "SUCCESS", "20.05"),
  ]);
  assert.equal(balances.grossCollected.toFixed(2), "300.30");
  assert.equal(balances.successfulRefunded.toFixed(2), "20.05");
  assert.equal(balances.refundableBalance.toFixed(2), "280.25");
});

test("PENDING reserves, SUCCESS reduces, and FAILED releases refundable balance", () => {
  const balances = calculateRefundBalances([
    original,
    payment("REFUND", "PENDING", "100.00", 7),
    payment("REFUND", "SUCCESS", "200.00", 7),
    payment("REFUND", "FAILED", "600.00", 7),
  ]);
  assert.equal(balances.reservedRefund.toFixed(2), "100.00");
  assert.equal(balances.successfulRefunded.toFixed(2), "200.00");
  assert.equal(balances.refundableBalance.toFixed(2), "700.00");
});

test("partial and multiple linked refunds use Decimal-safe original balance", () => {
  const balance = calculateOriginalPaymentRefundableBalance(original, [
    payment("REFUND", "SUCCESS", "100.10", 7),
    payment("REFUND", "PENDING", "200.20", 7),
    payment("REFUND", "FAILED", "999.00", 7),
  ]);
  assert.equal(balance.toFixed(2), "699.70");
});

test("exact full refund is accepted and returns normalized domain values", () => {
  const result = validateRefundCreation({
    amount: "1000.00",
    expectedInvoiceId: 3,
    originalPayment: original,
    invoicePayments: [original],
    linkedRefunds: [],
    refundReason: "  approved cancellation  ",
  });
  assert.equal(result.amount.toFixed(2), "1000.00");
  assert.equal(result.refundReason, "approved cancellation");
  assert.equal(result.originalPaymentRefundableBalance.toFixed(2), "1000.00");
});

test("refund validation requires positive amount and a nonblank reason", () => {
  for (const amount of [0, "0.00", -1, "not-money"]) {
    expectCode(() => validateRefundCreation({
      amount, expectedInvoiceId: 3, originalPayment: original,
      invoicePayments: [original], refundReason: "valid",
    }), "INVALID_REFUND_AMOUNT");
  }
  expectCode(() => validateRefundCreation({
    amount: 1, expectedInvoiceId: 3, originalPayment: original,
    invoicePayments: [original], refundReason: "   ",
  }), "REFUND_REASON_REQUIRED");
});

test("refund validation requires a same-Invoice successful collection Payment", () => {
  expectCode(() => validateRefundCreation({
    amount: 1, expectedInvoiceId: 3, originalPayment: null,
    invoicePayments: [], refundReason: "valid",
  }), "ORIGINAL_PAYMENT_REQUIRED");
  expectCode(() => validateRefundCreation({
    amount: 1, expectedInvoiceId: 99, originalPayment: original,
    invoicePayments: [original], refundReason: "valid",
  }), "ORIGINAL_PAYMENT_NOT_FOUND");
  expectCode(() => validateRefundCreation({
    amount: 1, expectedInvoiceId: 3,
    originalPayment: { ...original, status: "PENDING" },
    invoicePayments: [original], refundReason: "valid",
  }), "ORIGINAL_PAYMENT_NOT_SUCCESSFUL");
  for (const type of ["REFUND", "UNKNOWN"]) {
    expectCode(() => validateRefundCreation({
      amount: 1, expectedInvoiceId: 3,
      originalPayment: { ...original, type },
      invoicePayments: [original], refundReason: "valid",
    }), "INVALID_ORIGINAL_PAYMENT_TYPE");
  }
});

test("over-refund is rejected against invoice and original-Payment balances", () => {
  expectCode(() => validateRefundCreation({
    amount: "700.01", expectedInvoiceId: 3, originalPayment: original,
    invoicePayments: [original, payment("REFUND", "PENDING", "300.00", 7)],
    linkedRefunds: [payment("REFUND", "PENDING", "300.00", 7)],
    refundReason: "valid",
  }), "REFUND_AMOUNT_EXCEEDS_BALANCE");

  expectCode(() => validateRefundCreation({
    amount: "500.01", expectedInvoiceId: 3,
    originalPayment: { ...original, amount: "500.00" },
    invoicePayments: [original], linkedRefunds: [], refundReason: "valid",
  }), "REFUND_AMOUNT_EXCEEDS_BALANCE");
});

test("lock helper preserves Booking, Invoice, original Payment, linked refunds order", async () => {
  const locks = [];
  const tx = {
    $queryRaw: async (query) => {
      const sql = Array.isArray(query)
        ? query.join("")
        : query.strings?.join("") || String(query);
      locks.push(sql);
      return sql.includes("original_payment_id")
        ? [{ id: 9 }, { id: 12 }]
        : [];
    },
  };
  const rows = await lockRefundCreationRows(tx, {
    bookingId: 1, invoiceId: 3, originalPaymentId: 7,
  });
  assert.equal(locks.length, 4);
  assert.match(locks[0], /Booking/);
  assert.match(locks[1], /Invoice/);
  assert.match(locks[2], /Payment WHERE id/);
  assert.match(locks[3], /original_payment_id/);
  assert.match(locks[3], /ORDER BY id ASC/);
  assert.deepEqual(rows, [{ id: 9 }, { id: 12 }]);
});

test("foundation introduces no lifecycle or controller integration", async () => {
  const refundSource = await readFile(new URL("../src/services/payment/refund.service.js", import.meta.url), "utf8");
  assert.doesNotMatch(refundSource, /booking\.(update|create)|invoice\.(update|create)/);
  assert.doesNotMatch(refundSource, /res\.(json|send|status)/);
});
