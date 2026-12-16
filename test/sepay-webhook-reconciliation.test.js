import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { parseSePayWebhook, SePayPayloadError } from "../src/integrations/sepay.js";
import { reconcileSePayPayment } from "../src/services/payment/reconciliation.service.js";
import { updatePaymentStatus } from "../src/services/payment/payment.service.js";

const noEmail = async () => ({ outcome: "SENT" });

test("inbound reconciliation persists provider identity only through ProviderEvent", () => {
  const source = readFileSync(new URL("../src/services/payment/reconciliation.service.js", import.meta.url), "utf8");
  assert.match(source, /bindProviderEvent/);
  assert.match(source, /findProviderEventByIdentity/);
  assert.match(source, /findProviderEventByPayment/);
});

const payload = (overrides = {}) => ({
  id: 92704,
  gateway: "MBBank",
  transactionDate: "2026-09-02 22:30:00",
  accountNumber: "not-logged",
  code: "DH4",
  content: "DH4 thanh toan",
  transferType: "in",
  transferAmount: 100,
  referenceCode: "FT123",
  description: "payer text",
  ...overrides,
});

function errorCode(fn, code) {
  assert.throws(fn, (error) => error instanceof SePayPayloadError && error.code === code);
}

test("parser uses the actual SePay fields and Java-compatible reference fallbacks", () => {
  for (const field of ["code", "content", "description"]) {
    const source = { code: null, content: "", description: "", [field]: "pay dh123 now" };
    const result = parseSePayWebhook(payload(source));
    assert.equal(result.paymentId, 123);
    assert.equal(result.providerTransactionId, "92704");
    assert.equal(result.amount, "100");
    assert.equal(result.direction, "in");
    assert.equal(result.accountNumber, "not-logged");
  }
  assert.equal(parseSePayWebhook(payload({ id: "00042" })).providerTransactionId, "42");
});

test("parser accepts the official provider shape and nullable or empty optional fields", () => {
  const parsed = parseSePayWebhook({
    id: 92704,
    gateway: "Vietcombank",
    transactionDate: "2024-07-02 11:08:33",
    accountNumber: "1017588888",
    subAccount: "",
    code: null,
    content: "Thanh toan DH123",
    transferType: "in",
    description: "",
    transferAmount: 10000,
    accumulated: 0,
    referenceCode: "",
  });
  assert.equal(parsed.providerTransactionId, "92704");
  assert.equal(parsed.paymentId, 123);
  assert.equal(parsed.amount, "10000");
  assert.equal(parsed.transactionDate, "2024-07-02 11:08:33");
  assert.equal(parsed.referenceCode, null);
});

test("parser rejects malformed, ambiguous, outbound, missing-id, and invalid-amount events", () => {
  errorCode(() => parseSePayWebhook(payload({ code: null, content: "none", description: "" })), "MALFORMED_PAYMENT_REFERENCE");
  errorCode(() => parseSePayWebhook(payload({ code: "DH4", content: "DH5" })), "AMBIGUOUS_PAYMENT_REFERENCE");
  errorCode(() => parseSePayWebhook(payload({ transferType: "out" })), "UNSUPPORTED_TRANSFER_TYPE");
  errorCode(() => parseSePayWebhook(payload({ id: null })), "MISSING_PROVIDER_TRANSACTION_ID");
  for (const amount of [0, -1, 1.5, "1.5", null])
    errorCode(() => parseSePayWebhook(payload({ transferAmount: amount })), "INVALID_TRANSFER_AMOUNT");
});

function paymentClient({
  paymentStatus = "PENDING",
  paymentMethod = "TRANSFER",
  paymentType = "DEPOSIT",
  paymentAmount = "100.00",
  bookingStatus = "PENDING",
  invoiceStatus = "PENDING",
  existingProviderOwner = null,
  throwUniqueOnUpdate = false,
  competingPayments = [],
} = {}) {
  const calls = [];
  const state = {
    booking: { id: 3, status: bookingStatus },
    invoice: { id: 9, bookingId: 3, status: invoiceStatus },
    payment: {
      id: 4,
      invoiceId: 9,
      amount: new Prisma.Decimal(paymentAmount),
      method: paymentMethod,
      type: paymentType,
      status: paymentStatus,
      paidAt: paymentStatus === "SUCCESS" ? new Date("2026-09-01T00:00:00Z") : null,
    },
    providerEvent: null,
    competingPayments: competingPayments.map((item) => ({
      amount: new Prisma.Decimal("1.00"),
      method: "TRANSFER",
      paidAt: null,
      ...item,
    })),
  };

  const joinedPayment = () => ({
    ...state.payment,
    invoice: { ...state.invoice, booking: { ...state.booking } },
  });

  const tx = {
    $queryRaw: async (strings, value) => {
      calls.push(["lock", strings.join("?").replace(/\s+/g, " ").trim(), value]);
      return [{ id: value }];
    },
    payment: {
      findUnique: async ({ where }) => {
        return where.id === state.payment.id ? joinedPayment() : null;
      },
      findMany: async () => state.competingPayments
        .filter((item) => item.status === "PENDING" && item.type !== "REFUND" && item.id !== state.payment.id)
        .sort((left, right) => left.id - right.id)
        .map(({ id }) => ({ id })),
      update: async ({ data }) => {
        calls.push(["payment.update", data]);
        Object.assign(state.payment, data);
        return { ...state.payment };
      },
      updateMany: async ({ where, data }) => {
        const ids = new Set(where.id.in);
        let count = 0;
        for (const item of state.competingPayments) {
          if (ids.has(item.id) && item.status === "PENDING" && item.type !== "REFUND") {
            item.status = data.status;
            count += 1;
          }
        }
        calls.push(["payment.updateMany", { ids: [...ids], data }]);
        return { count };
      },
    },
    providerEvent: {
      findUnique: async ({ where }) => {
        if (where.paymentId !== undefined) {
          return state.providerEvent?.paymentId === where.paymentId ? state.providerEvent : null;
        }
        if (where.provider_accountScope_direction_providerTransactionId) {
          if (existingProviderOwner && !throwUniqueOnUpdate) {
            return { id: 88, paymentId: existingProviderOwner.id, receivedAt: new Date() };
          }
          const identity = where.provider_accountScope_direction_providerTransactionId;
          return state.providerEvent
            && state.providerEvent.provider === identity.provider
            && state.providerEvent.accountScope === identity.accountScope
            && state.providerEvent.direction === identity.direction
            && state.providerEvent.providerTransactionId === identity.providerTransactionId
            ? state.providerEvent
            : null;
        }
        return null;
      },
      create: async ({ data }) => {
        if (throwUniqueOnUpdate) {
          const error = new Error("unique");
          error.code = "P2002";
          throw error;
        }
        state.providerEvent = { id: 77, ...data };
        calls.push(["providerEvent.create", data]);
        return state.providerEvent;
      },
    },
    invoice: {
      findUnique: async () => ({
        ...state.invoice,
        discountAmount: new Prisma.Decimal(0),
        items: [{ unitPrice: new Prisma.Decimal(100), quantity: 1 }],
        payments: [{ ...state.payment }, ...state.competingPayments],
      }),
      update: async ({ data }) => {
        calls.push(["invoice.update", data]);
        Object.assign(state.invoice, data);
        return { ...state.invoice };
      },
    },
    booking: {
      findFirst: async () => ({
        ...state.booking,
        invoice: { ...state.invoice, payments: [{ ...state.payment }] },
      }),
      update: async ({ data }) => {
        calls.push(["booking.update", data]);
        Object.assign(state.booking, data);
        return { ...state.booking };
      },
    },
  };

  let queue = Promise.resolve();
  const client = {
    payment: {
      findUnique: async ({ where }) => {
        return where.id === 4
          ? { id: 4, invoiceId: 9, status: state.payment.status, invoice: { bookingId: 3 } }
          : null;
      },
    },
    providerEvent: {
      findUnique: async ({ where }) => {
        if (where.provider_accountScope_direction_providerTransactionId && existingProviderOwner) {
          return { paymentId: existingProviderOwner.id };
        }
        if (where.paymentId !== undefined) {
          return state.providerEvent?.paymentId === where.paymentId ? state.providerEvent : null;
        }
        const identity = where.provider_accountScope_direction_providerTransactionId;
        return state.providerEvent
          && state.providerEvent.provider === identity?.provider
          && state.providerEvent.accountScope === identity?.accountScope
          && state.providerEvent.direction === identity?.direction
          && state.providerEvent.providerTransactionId === identity?.providerTransactionId
          ? state.providerEvent
          : null;
      },
    },
    $transaction: (callback) => {
      const result = queue.then(() => callback(tx));
      queue = result.catch(() => {});
      return result;
    },
  };

  return { client, calls, state };
}

const event = (overrides = {}) => ({
  paymentId: 4,
  providerTransactionId: "92704",
  amount: "100",
  direction: "in",
  accountNumber: "hotel-account",
  ...overrides,
});

test("happy path locks Booking then Invoice then Payment and applies existing domain helpers", async () => {
  const { client, calls, state } = paymentClient();
  const result = await reconcileSePayPayment(client, event(), {
    now: new Date("2026-09-02T15:30:00Z"),
    expectedAccountNumber: "hotel-account",
    sendConfirmationEmail: noEmail,
  });
  assert.equal(result.outcome, "PROCESSED");
  assert.equal(state.payment.status, "SUCCESS");
  assert.equal(state.providerEvent.providerTransactionId, "92704");
  assert.equal(state.providerEvent.paymentId, 4);
  assert.equal(state.providerEvent.direction, "IN");
  assert.equal(state.providerEvent.accountScope, "PRIMARY_INBOUND");
  assert.equal(state.providerEvent.receivedAt.toISOString(), "2026-09-02T15:30:00.000Z");
  assert.equal(state.payment.paidAt.toISOString(), "2026-09-02T15:30:00.000Z");
  assert.equal(state.invoice.paidAmount.equals(100), true);
  assert.equal(state.invoice.remainingAmount.equals(0), true);
  assert.equal(state.invoice.status, "ACTIVE");
  assert.equal(state.booking.status, "CONFIRMED");
  assert.deepEqual(calls.filter(([name]) => name === "lock").slice(0, 3).map(([, sql]) => sql), [
    "SELECT id FROM Booking WHERE id = ? FOR UPDATE",
    "SELECT id FROM Invoice WHERE id = ? FOR UPDATE",
    "SELECT id FROM Payment WHERE id = ? FOR UPDATE",
  ]);
});

test("amount mismatch and unsupported Payment properties cause no mutation", async () => {
  for (const [options, expected] of [
    [{ paymentAmount: "99.00" }, "AMOUNT_MISMATCH"],
    [{ paymentAmount: "101.00" }, "AMOUNT_MISMATCH"],
    [{ paymentMethod: "CASH" }, "UNSUPPORTED_PAYMENT_METHOD"],
    [{ paymentType: "REFUND" }, "UNSUPPORTED_PAYMENT_TYPE"],
  ]) {
    const { client, calls, state } = paymentClient(options);
    const result = await reconcileSePayPayment(client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail });
    assert.equal(result.reason, expected);
    assert.equal(state.payment.status, "PENDING");
    assert.equal(calls.some(([name]) => name === "invoice.update" || name === "booking.update"), false);
  }

  const accountMismatch = paymentClient();
  const accountResult = await reconcileSePayPayment(
    accountMismatch.client,
    event({ accountNumber: "unexpected-account" }),
    { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail },
  );
  assert.equal(accountResult.reason, "ACCOUNT_MISMATCH");
  assert.equal(accountMismatch.calls.length, 0);

  await assert.rejects(
    reconcileSePayPayment(paymentClient().client, event(), { expectedAccountNumber: "" }),
    (error) => error.code === "SEPAY_ACCOUNT_NOT_CONFIGURED",
  );
});

test("sequential duplicate and transaction reuse across another Payment are safe", async () => {
  const fixture = paymentClient();
  assert.equal((await reconcileSePayPayment(fixture.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail })).outcome, "PROCESSED");
  const mutationCount = fixture.calls.filter(([name]) => name === "payment.update").length;
  const duplicate = await reconcileSePayPayment(fixture.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail });
  assert.equal(duplicate.outcome, "DUPLICATE");
  assert.equal(fixture.calls.filter(([name]) => name === "payment.update").length, mutationCount);

  const conflict = paymentClient({ existingProviderOwner: { id: 51 } });
  assert.equal((await reconcileSePayPayment(conflict.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail })).reason, "PROVIDER_TRANSACTION_CONFLICT");
  assert.equal(conflict.state.payment.status, "PENDING");
});

test("different provider event cannot bind to a Payment that already has an event", async () => {
  const fixture = paymentClient();
  assert.equal((await reconcileSePayPayment(
    fixture.client,
    event(),
    { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail },
  )).outcome, "PROCESSED");
  const conflict = await reconcileSePayPayment(
    fixture.client,
    event({ providerTransactionId: "92705" }),
    { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail },
  );
  assert.equal(conflict.outcome, "IGNORED");
  assert.equal(conflict.reason, "PAYMENT_PROVIDER_EVENT_CONFLICT");
  assert.equal(fixture.calls.filter(([name]) => name === "payment.update").length, 1);
});

test("database uniqueness resolves concurrent duplicate and cross-Payment conflict", async () => {
  const duplicate = paymentClient({ throwUniqueOnUpdate: true, existingProviderOwner: { id: 4 } });
  const duplicateResult = await reconcileSePayPayment(duplicate.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail });
  assert.equal(duplicateResult.outcome, "DUPLICATE");
  assert.equal(duplicateResult.reason, "CONCURRENT_DUPLICATE");

  const conflict = paymentClient({ throwUniqueOnUpdate: true, existingProviderOwner: { id: 51 } });
  const conflictResult = await reconcileSePayPayment(conflict.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail });
  assert.equal(conflictResult.outcome, "IGNORED");
  assert.equal(conflictResult.reason, "PROVIDER_TRANSACTION_CONFLICT");

  const unrelated = paymentClient({ throwUniqueOnUpdate: true });
  await assert.rejects(
    reconcileSePayPayment(unrelated.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail }),
    (error) => error?.code === "P2002",
  );
});

test("two simultaneous deliveries serialize to one mutation and one duplicate", async () => {
  const fixture = paymentClient();
  const sends = [];
  const sendConfirmationEmail = async (bookingId) => { sends.push(bookingId); return { outcome: "SENT" }; };
  const results = await Promise.all([
    reconcileSePayPayment(fixture.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail }),
    reconcileSePayPayment(fixture.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail }),
  ]);
  assert.deepEqual(results.map((result) => result.outcome).sort(), ["DUPLICATE", "PROCESSED"]);
  assert.equal(fixture.calls.filter(([name]) => name === "payment.update").length, 1);
  assert.equal(fixture.calls.filter(([name]) => name === "booking.update").length, 1);
  assert.deepEqual(sends, [3]);
});

test("FAILED is not reopened and manual SUCCESS is only bound to provider evidence", async () => {
  const failed = paymentClient({ paymentStatus: "FAILED" });
  assert.equal((await reconcileSePayPayment(failed.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail })).reason, "PAYMENT_FAILED");
  assert.equal(failed.state.payment.status, "FAILED");

  const manual = paymentClient({ paymentStatus: "SUCCESS", bookingStatus: "CONFIRMED", invoiceStatus: "ACTIVE" });
  const result = await reconcileSePayPayment(manual.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail });
  assert.equal(result.reason, "MANUAL_SUCCESS_BOUND");
  assert.equal(manual.state.providerEvent.providerTransactionId, "92704");
  assert.equal(manual.calls.some(([name]) => name === "booking.update"), false);
});

test("Booking lifecycle is never resurrected by a webhook", async () => {
  for (const status of ["CONFIRMED", "CANCELLED", "NO_SHOW", "CHECKED_IN", "CHECKED_OUT"]) {
    const invoiceStatus = status === "CANCELLED" ? "CANCELLED" : status === "CHECKED_OUT" ? "DONE" : "ACTIVE";
    const fixture = paymentClient({ bookingStatus: status, invoiceStatus });
    const result = await reconcileSePayPayment(fixture.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail });
    assert.equal(result.outcome, "PROCESSED");
    assert.equal(fixture.state.payment.status, "SUCCESS");
    assert.equal(fixture.state.booking.status, status);
    assert.equal(fixture.state.invoice.status, invoiceStatus);
  }
});

test("manual staff races serialize on Booking and cannot overwrite webhook SUCCESS", async () => {
  const successRace = paymentClient();
  const [webhookResult, manualSuccess] = await Promise.all([
    reconcileSePayPayment(successRace.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail }),
    updatePaymentStatus(successRace.client, 4, "SUCCESS", { sendConfirmationEmail: noEmail }),
  ]);
  assert.equal(webhookResult.outcome, "PROCESSED");
  assert.equal(manualSuccess.payment.status, "SUCCESS");
  assert.equal(successRace.state.providerEvent.providerTransactionId, "92704");

  const failedRace = paymentClient();
  const results = await Promise.allSettled([
    reconcileSePayPayment(failedRace.client, event(), { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail }),
    updatePaymentStatus(failedRace.client, 4, "FAILED", { sendConfirmationEmail: noEmail }),
  ]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[0].value.outcome, "PROCESSED");
  assert.equal(results[1].status, "rejected");
  assert.equal(failedRace.state.payment.status, "SUCCESS");

  const manualFailedFirst = paymentClient();
  await updatePaymentStatus(manualFailedFirst.client, 4, "FAILED", { sendConfirmationEmail: noEmail });
  const ignored = await reconcileSePayPayment(
    manualFailedFirst.client,
    event(),
    { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail },
  );
  assert.equal(ignored.reason, "PAYMENT_FAILED");
});

test("manual status updates lock Booking then Invoice then Payment", async () => {
  const fixture = paymentClient();
  await updatePaymentStatus(fixture.client, 4, "SUCCESS", { sendConfirmationEmail: noEmail });
  assert.deepEqual(
    fixture.calls
      .filter(([name]) => name === "lock")
      .slice(0, 3)
      .map(([, sql]) => sql),
    [
      "SELECT id FROM Booking WHERE id = ? FOR UPDATE",
      "SELECT id FROM Invoice WHERE id = ? FOR UPDATE",
      "SELECT id FROM Payment WHERE id = ? FOR UPDATE",
    ],
  );
});

test("SePay dispatches once after committed confirmation and duplicate dispatches zero", async () => {
  const fixture = paymentClient();
  const originalTransaction = fixture.client.$transaction;
  let transactionResolved = false;
  fixture.client.$transaction = async (callback) => {
    const result = await originalTransaction(callback);
    transactionResolved = true;
    return result;
  };
  const sends = [];
  const options = {
    expectedAccountNumber: "hotel-account",
    sendConfirmationEmail: async (bookingId) => {
      assert.equal(transactionResolved, true);
      sends.push(bookingId);
      return { outcome: "SENT" };
    },
  };
  const first = await reconcileSePayPayment(fixture.client, event(), options);
  assert.equal(first.outcome, "PROCESSED");
  assert.deepEqual(sends, [3]);
  assert.equal(Object.hasOwn(first, "newlyConfirmed"), false);

  transactionResolved = false;
  const duplicate = await reconcileSePayPayment(fixture.client, event(), options);
  assert.equal(duplicate.outcome, "DUPLICATE");
  assert.deepEqual(sends, [3]);
});

test("unexpected SePay email failure remains post-commit and cannot change reconciliation", async () => {
  const fixture = paymentClient();
  const result = await reconcileSePayPayment(fixture.client, event(), {
    expectedAccountNumber: "hotel-account",
    sendConfirmationEmail: async () => { throw new Error("unexpected sender failure"); },
  });
  assert.equal(result.outcome, "PROCESSED");
  assert.equal(result.reason, "PAYMENT_RECONCILED");
  assert.equal(fixture.state.payment.status, "SUCCESS");
  assert.equal(fixture.state.booking.status, "CONFIRMED");
  assert.equal(fixture.state.providerEvent.paymentId, 4);
});

test("SePay full settlement invalidates competing collections once and preserves REFUND", async () => {
  const fixture = paymentClient({
    competingPayments: [
      { id: 8, invoiceId: 9, type: "ROOM_PAYMENT", status: "PENDING" },
      { id: 6, invoiceId: 9, type: "SERVICE_PAYMENT", status: "PENDING" },
      { id: 7, invoiceId: 9, type: "REFUND", status: "PENDING" },
    ],
  });
  const options = { expectedAccountNumber: "hotel-account", sendConfirmationEmail: noEmail };

  const first = await reconcileSePayPayment(fixture.client, event(), options);
  assert.equal(first.reason, "PAYMENT_RECONCILED");
  assert.deepEqual(fixture.state.competingPayments.map(({ id, status }) => [id, status]), [
    [8, "FAILED"], [6, "FAILED"], [7, "PENDING"],
  ]);
  assert.deepEqual(fixture.calls.find(([name]) => name === "payment.updateMany")[1].ids, [6, 8]);
  assert.equal(fixture.state.providerEvent.paymentId, 4);

  const mutationCount = fixture.calls.filter(([name]) => name === "payment.updateMany").length;
  const replay = await reconcileSePayPayment(fixture.client, event(), options);
  assert.equal(replay.outcome, "DUPLICATE");
  assert.equal(replay.reason, "ALREADY_PROCESSED");
  assert.equal(fixture.calls.filter(([name]) => name === "payment.updateMany").length, mutationCount);
  assert.equal(fixture.state.providerEvent.id, 77);
});
