export class SePayPayloadError extends Error {
  constructor(code, message, safeContext = {}) {
    super(message);
    this.name = "SePayPayloadError";
    this.code = code;
    this.safeContext = safeContext;
  }
}

function providerTransactionId(value) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    return String(value);
  }

  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return null;

  try {
    const normalized = BigInt(value.trim());
    return normalized > 0n ? normalized.toString() : null;
  } catch {
    return null;
  }
}

function transferAmount(value) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    return String(value);
  }

  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return null;

  try {
    const normalized = BigInt(value.trim());
    return normalized > 0n ? normalized.toString() : null;
  } catch {
    return null;
  }
}

function paymentIds(payload) {
  const ids = new Set();

  for (const field of ["code", "content", "description"]) {
    const value = payload[field];
    if (typeof value !== "string") continue;

    for (const match of value.matchAll(/\bDH(\d+)\b/gi)) {
      const id = Number(match[1]);
      if (Number.isSafeInteger(id) && id > 0) ids.add(id);
    }
  }

  return [...ids];
}

export function parseSePayWebhook(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new SePayPayloadError("INVALID_PAYLOAD", "Invalid SePay payload");
  }

  const transactionId = providerTransactionId(payload.id);
  if (!transactionId) {
    throw new SePayPayloadError(
      "MISSING_PROVIDER_TRANSACTION_ID",
      "Missing SePay transaction id",
    );
  }

  const safeContext = { providerTransactionId: transactionId };

  if (payload.transferType !== "in") {
    throw new SePayPayloadError(
      "UNSUPPORTED_TRANSFER_TYPE",
      "Only inbound SePay transfers are supported",
      safeContext,
    );
  }

  const amount = transferAmount(payload.transferAmount);
  if (!amount) {
    throw new SePayPayloadError(
      "INVALID_TRANSFER_AMOUNT",
      "Invalid SePay transfer amount",
      safeContext,
    );
  }

  const ids = paymentIds(payload);
  if (ids.length !== 1) {
    throw new SePayPayloadError(
      ids.length === 0
        ? "MALFORMED_PAYMENT_REFERENCE"
        : "AMBIGUOUS_PAYMENT_REFERENCE",
      "Invalid SePay payment reference",
      safeContext,
    );
  }

  return {
    provider: "SEPAY",
    providerTransactionId: transactionId,
    paymentId: ids[0],
    amount,
    direction: "in",
    accountNumber:
      typeof payload.accountNumber === "string" && payload.accountNumber.trim()
        ? payload.accountNumber.trim()
        : null,
    transactionDate:
      typeof payload.transactionDate === "string"
        ? payload.transactionDate
        : null,
    referenceCode:
      typeof payload.referenceCode === "string" && payload.referenceCode.trim()
        ? payload.referenceCode.trim()
        : null,
  };
}

function exactRefundId(payload) {
  const code = typeof payload.code === "string" ? payload.code.trim() : "";
  if (code) {
    const match = /^DH([1-9]\d*)$/.exec(code);
    if (!match) return { error: "MALFORMED_REFUND_REFERENCE" };
    const id = Number(match[1]);
    return Number.isSafeInteger(id)
      ? { id }
      : { error: "MALFORMED_REFUND_REFERENCE" };
  }

  const content = typeof payload.content === "string" ? payload.content : "";
  const matches = [...content.matchAll(/(?<![A-Za-z0-9])DH([1-9]\d*)(?![A-Za-z0-9])/g)];
  if (matches.length !== 1) {
    return { error: matches.length ? "AMBIGUOUS_REFUND_REFERENCE" : "MALFORMED_REFUND_REFERENCE" };
  }
  const id = Number(matches[0][1]);
  return Number.isSafeInteger(id)
    ? { id }
    : { error: "MALFORMED_REFUND_REFERENCE" };
}

export function parseSePayRefundWebhook(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new SePayPayloadError("INVALID_PAYLOAD", "Invalid SePay payload");
  }
  const transactionId = providerTransactionId(payload.id);
  if (!transactionId) {
    throw new SePayPayloadError("MISSING_PROVIDER_TRANSACTION_ID", "Missing SePay transaction id");
  }
  const safeContext = { providerTransactionId: transactionId };
  if (payload.transferType !== "out") {
    throw new SePayPayloadError("UNSUPPORTED_TRANSFER_TYPE", "Only outbound SePay transfers are supported", safeContext);
  }
  const amount = transferAmount(payload.transferAmount);
  if (!amount) {
    throw new SePayPayloadError("INVALID_TRANSFER_AMOUNT", "Invalid SePay transfer amount", safeContext);
  }
  const reference = exactRefundId(payload);
  if (reference.error) {
    throw new SePayPayloadError(reference.error, "Invalid SePay refund reference", safeContext);
  }
  const accountNumber = typeof payload.accountNumber === "string" && payload.accountNumber.trim()
    ? payload.accountNumber.trim()
    : null;
  if (!accountNumber) {
    throw new SePayPayloadError("MISSING_SOURCE_ACCOUNT", "Missing SePay source account", safeContext);
  }
  return {
    provider: "SEPAY",
    providerTransactionId: transactionId,
    paymentId: reference.id,
    amount,
    direction: "out",
    accountNumber,
    transactionDate: typeof payload.transactionDate === "string" ? payload.transactionDate : null,
  };
}

