export const SEPAY_PROVIDER = "SEPAY";
export const PROVIDER_DIRECTIONS = Object.freeze({ in: "IN", out: "OUT" });

export class ProviderEventConflictError extends Error {
  constructor(code, owner = null) {
    super(code);
    this.name = "ProviderEventConflictError";
    this.code = code;
    this.owner = owner;
  }
}

export function providerEventIdentity({
  provider = SEPAY_PROVIDER,
  accountScope,
  direction,
  providerTransactionId,
}) {
  const scope = typeof accountScope === "string" ? accountScope.trim() : "";
  const transactionId = String(providerTransactionId ?? "");
  const normalizedDirection = PROVIDER_DIRECTIONS[direction] ?? direction;
  if (!scope) throw new ProviderEventConflictError("PROVIDER_ACCOUNT_SCOPE_NOT_CONFIGURED");
  if (!Object.values(PROVIDER_DIRECTIONS).includes(normalizedDirection))
    throw new ProviderEventConflictError("INVALID_PROVIDER_DIRECTION");
  if (!/^\d+$/.test(transactionId) || transactionId === "0")
    throw new ProviderEventConflictError("INVALID_PROVIDER_TRANSACTION_ID");
  return {
    provider,
    accountScope: scope,
    direction: normalizedDirection,
    providerTransactionId: transactionId,
  };
}

export async function findProviderEventByIdentity(tx, identity) {
  return tx.providerEvent.findUnique({
    where: {
      provider_accountScope_direction_providerTransactionId: identity,
    },
    select: { id: true, paymentId: true, receivedAt: true },
  });
}

export async function findProviderEventByPayment(tx, paymentId) {
  return tx.providerEvent.findUnique({
    where: { paymentId },
    select: {
      id: true,
      paymentId: true,
      provider: true,
      accountScope: true,
      direction: true,
      providerTransactionId: true,
      receivedAt: true,
    },
  });
}

export async function bindProviderEvent(tx, { identity, paymentId, receivedAt }) {
  const existingIdentity = await findProviderEventByIdentity(tx, identity);
  if (existingIdentity) {
    if (existingIdentity.paymentId === paymentId) return { outcome: "DUPLICATE", event: existingIdentity };
    throw new ProviderEventConflictError("PROVIDER_EVENT_PAYMENT_CONFLICT", existingIdentity);
  }

  const existingPayment = await findProviderEventByPayment(tx, paymentId);
  if (existingPayment) throw new ProviderEventConflictError("PAYMENT_PROVIDER_EVENT_CONFLICT", existingPayment);

  const event = await tx.providerEvent.create({
    data: { ...identity, paymentId, receivedAt },
    select: { id: true, paymentId: true, receivedAt: true },
  });
  return { outcome: "CREATED", event };
}

