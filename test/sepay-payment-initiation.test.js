import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import {
  assertSePayTransferCheckoutEligible,
  buildSePayBankTransferCheckout,
  PaymentInitiationError,
} from "../src/services/payment/initiation.service.js";
import { parseSePayWebhook } from "../src/integrations/sepay.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const env = {
  SEPAY_BANK_ACCOUNT: "test-account-001",
  SEPAY_BANK_CODE: "TestBank",
};

function eligiblePayment(overrides = {}) {
  return {
    id: 43,
    invoiceId: 38,
    method: "TRANSFER",
    type: "DEPOSIT",
    status: "PENDING",
    amount: 10_000,
    invoice: { id: 38 },
    ...overrides,
  };
}

function assertInitiationError(fn, { status = 400 } = {}) {
  assert.throws(fn, (error) => (
    error instanceof PaymentInitiationError && error.status === status
  ));
}

test("direct checkout uses authoritative amount, configured bank data, and exact DH reference", () => {
  const result = buildSePayBankTransferCheckout({
    paymentId: 43,
    invoiceId: 38,
    amount: 10_000,
    env,
  });
  const qr = new URL(result.qrUrl);

  assert.equal(qr.origin, "https://vietqr.app");
  assert.equal(qr.pathname, "/img");
  assert.equal(qr.searchParams.get("acc"), env.SEPAY_BANK_ACCOUNT);
  assert.equal(qr.searchParams.get("bank"), env.SEPAY_BANK_CODE);
  assert.equal(qr.searchParams.get("amount"), "10000");
  assert.equal(qr.searchParams.get("des"), "DH43");
  assert.equal(qr.searchParams.get("template"), "compact");
  assert.equal(qr.searchParams.get("download"), "false");
  assert.equal(result.transferReference, "DH43");
  assert.equal(result.transferDescription, "DH43");
  assert.equal(result.amount, 10_000);
});

test("former checkoutURL, fields, and paymentId response shape remains available", () => {
  const result = buildSePayBankTransferCheckout({
    paymentId: 43,
    invoiceId: 38,
    amount: 10_000,
    env,
  });

  assert.equal(result.checkoutURL, result.qrUrl);
  assert.equal(result.paymentId, 43);
  assert.equal(result.invoiceId, 38);
  assert.equal(result.fields.order_invoice_number, "DH43");
  assert.equal(result.fields.order_amount, 10_000);
  assert.equal(result.fields.order_description, "DH43");
  assert.equal(result.fields.bank_account, env.SEPAY_BANK_ACCOUNT);
});

test("checkout response exposes no provider or webhook secrets", () => {
  const result = buildSePayBankTransferCheckout({
    paymentId: 43,
    invoiceId: 38,
    amount: 10_000,
    env: {
      ...env,
      SEPAY_SECRET_KEY: "must-not-appear",
      SEPAY_WEBHOOK_SECRET: "must-not-appear-either",
    },
  });
  const serialized = JSON.stringify(result);

  assert.doesNotMatch(serialized, /must-not-appear/);
  assert.doesNotMatch(serialized, /secret|signature|authorization/i);
});

test("missing configuration and invalid identifiers or amounts fail closed", () => {
  assertInitiationError(() => buildSePayBankTransferCheckout({
    paymentId: 43, invoiceId: 38, amount: 10_000, env: {},
  }), { status: 503 });
  assertInitiationError(() => buildSePayBankTransferCheckout({
    paymentId: 0, invoiceId: 38, amount: 10_000, env,
  }));
  assertInitiationError(() => buildSePayBankTransferCheckout({
    paymentId: 43, invoiceId: 0, amount: 10_000, env,
  }));
  for (const amount of [0, -1, 1.5, Number.NaN]) {
    assertInitiationError(() => buildSePayBankTransferCheckout({
      paymentId: 43, invoiceId: 38, amount, env,
    }));
  }
});

test("Payment eligibility rejects missing, REFUND, wrong method, state, and Invoice", () => {
  assertInitiationError(() => assertSePayTransferCheckoutEligible(null), { status: 404 });
  assertInitiationError(() => assertSePayTransferCheckoutEligible(eligiblePayment({ type: "REFUND" })));
  assertInitiationError(() => assertSePayTransferCheckoutEligible(eligiblePayment({ method: "CASH" })));
  for (const status of ["SUCCESS", "FAILED"]) {
    assertInitiationError(() => assertSePayTransferCheckoutEligible(eligiblePayment({ status })));
  }
  assertInitiationError(() => assertSePayTransferCheckoutEligible(eligiblePayment({ invoice: null })));
  assert.equal(assertSePayTransferCheckoutEligible(eligiblePayment()).id, 43);
});

test("webhook parser matches the generated transfer reference", () => {
  const checkout = buildSePayBankTransferCheckout({
    paymentId: 43,
    invoiceId: 38,
    amount: 10_000,
    env,
  });
  const parsed = parseSePayWebhook({
    id: 92704,
    accountNumber: env.SEPAY_BANK_ACCOUNT,
    transferType: "in",
    transferAmount: checkout.amount,
    code: checkout.transferReference,
    content: checkout.transferDescription,
    description: checkout.transferDescription,
  });

  assert.equal(parsed.paymentId, 43);
  assert.equal(parsed.amount, "10000");
});

test("SDK dependency and obsolete private checkout config are removed", async () => {
  const [packageSource, helperSource, envExample] = await Promise.all([
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../src/services/payment/initiation.service.js", import.meta.url), "utf8"),
    readFile(new URL("../.env.example", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(packageSource, /sepay-pg-node/);
  assert.doesNotMatch(helperSource, /sepay-pg-node|SEPAY_SECRET_KEY|SEPAY_MERCHANT_ID|SEPAY_ENV/);
  assert.doesNotMatch(envExample, /SEPAY_SECRET_KEY|SEPAY_MERCHANT_ID|SEPAY_ENV/);
  assert.match(envExample, /SEPAY_WEBHOOK_SECRET/);
  assert.match(envExample, /SEPAY_BANK_ACCOUNT/);
  assert.match(envExample, /SEPAY_BANK_CODE/);
});

test("OpenAPI documents the direct QR contract and compatibility aliases", () => {
  const operation = swaggerSpec.paths["/api/payments/{id}/checkout-link"].post;
  const schema = swaggerSpec.components.schemas.CheckoutLink;

  assert.match(operation.description, /webhook-authoritative/);
  assert.ok(operation.responses[503]);
  for (const field of [
    "checkoutURL", "fields", "paymentId", "invoiceId", "qrUrl",
    "bankCode", "bankAccount", "amount", "transferReference",
  ]) {
    assert.ok(schema.required.includes(field));
  }
});
