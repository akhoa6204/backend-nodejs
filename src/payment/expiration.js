import { Prisma } from "@prisma/client";

export const DEFAULT_PAYMENT_EXPIRATION_MINUTES = 15;

export function getPaymentExpirationMinutes(env = process.env) {
  const raw = env.PAYMENT_EXPIRATION_MINUTES;

  if (raw == null || String(raw).trim() === "") {
    return DEFAULT_PAYMENT_EXPIRATION_MINUTES;
  }

  const value = Number(raw);
  return Number.isFinite(value) && Number.isInteger(value) && value > 0
    ? value
    : DEFAULT_PAYMENT_EXPIRATION_MINUTES;
}

export function paymentExpiresAt({
  type,
  now = new Date(),
  expirationMinutes = getPaymentExpirationMinutes(),
} = {}) {
  if (type === "REFUND") return null;

  const instant = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(instant.getTime())) throw new TypeError("Invalid Payment creation time");
  if (!Number.isInteger(expirationMinutes) || expirationMinutes <= 0) {
    throw new TypeError("Invalid Payment expiration duration");
  }

  return new Date(instant.getTime() + expirationMinutes * 60_000);
}

export function isPaymentExpired(payment, now = new Date()) {
  if (!payment?.expiredAt) return false;
  const deadline = payment.expiredAt instanceof Date
    ? payment.expiredAt
    : new Date(payment.expiredAt);
  const instant = now instanceof Date ? now : new Date(now);
  return !Number.isNaN(deadline.getTime())
    && !Number.isNaN(instant.getTime())
    && deadline <= instant;
}


export async function transitionExpiredPendingPayment(tx, { paymentId, now }) {
  if (!tx?.$queryRaw || !tx?.payment?.findUnique || !tx?.payment?.updateMany) {
    throw new TypeError("Transaction client cannot expire Payment");
  }

  const locator = await tx.payment.findUnique({
    where: { id: paymentId },
    select: { invoiceId: true, invoice: { select: { bookingId: true } } },
  });
  if (!locator) return { transitioned: false, reason: "NOT_FOUND" };

  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM \`Booking\` WHERE id = ${locator.invoice.bookingId} FOR UPDATE
  `);
  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM \`Invoice\` WHERE id = ${locator.invoiceId} FOR UPDATE
  `);
  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM \`Payment\` WHERE id = ${paymentId} FOR UPDATE
  `);

  const payment = await tx.payment.findUnique({
    where: { id: paymentId },
    select: { id: true, invoiceId: true, status: true, type: true, expiredAt: true },
  });

  if (
    !payment
    || payment.invoiceId !== locator.invoiceId
    || payment.status !== "PENDING"
    || payment.type === "REFUND"
    || !payment.expiredAt
    || payment.expiredAt > now
  ) {
    return { transitioned: false, reason: "INELIGIBLE" };
  }

  const result = await tx.payment.updateMany({
    where: {
      id: paymentId,
      status: "PENDING",
      type: { not: "REFUND" },
      expiredAt: { not: null, lte: now },
    },
    data: { status: "FAILED" },
  });

  return result.count === 1
    ? { transitioned: true, reason: "EXPIRED" }
    : { transitioned: false, reason: "STATE_CHANGED" };
}

export async function expirePendingPayments({ client, now, log }) {
  const candidates = await client.payment.findMany({
    where: {
      status: "PENDING",
      type: { not: "REFUND" },
      expiredAt: { not: null, lte: now },
    },
    select: { id: true, invoiceId: true },
    orderBy: { id: "asc" },
  });

  const summary = { candidates: candidates.length, transitioned: 0, skipped: 0, failed: 0 };
  for (const candidate of candidates) {
    try {
      const result = await client.$transaction((tx) =>
        transitionExpiredPendingPayment(tx, { paymentId: candidate.id, now }),
      );
      if (result.transitioned) {
        summary.transitioned += 1;
        log.info(
          { paymentId: candidate.id, invoiceId: candidate.invoiceId, status: "FAILED" },
          "Expired pending Payment",
        );
      } else {
        summary.skipped += 1;
      }
    } catch (error) {
      summary.failed += 1;
      log.error(
        { err: error, paymentId: candidate.id, invoiceId: candidate.invoiceId },
        "Payment expiration transition failed",
      );
    }
  }

  log.debug?.(summary, "Payment expiration sweep completed");
  return summary;
}
