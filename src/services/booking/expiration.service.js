import { Prisma } from "@prisma/client";
import { COLLECTION_PAYMENT_TYPES } from "../../constants/payment.constants.js";

export const BOOKING_EXPIRATION_TIME_ZONE = "Asia/Ho_Chi_Minh";

export function overdueHotelToday(now = new Date()) {
  const instant = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(instant.getTime())) throw new TypeError("Invalid overdue sweep time");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BOOKING_EXPIRATION_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return new Date(`${value.year}-${value.month}-${value.day}T00:00:00.000Z`);
}

export function bookingPaymentCutoff(now, timeoutMinutes) {
  const instant = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(instant.getTime())) throw new TypeError("Invalid sweep time");
  if (!Number.isInteger(timeoutMinutes) || timeoutMinutes <= 0)
    throw new TypeError("Invalid Booking payment timeout");
  return new Date(instant.getTime() - timeoutMinutes * 60_000);
}

export async function transitionExpiredPendingBooking(
  tx,
  { bookingId, cutoff, now = new Date() },
) {
  if (!tx?.$queryRaw || !tx?.booking?.findUnique || !tx?.booking?.updateMany || !tx?.payment?.findFirst)
    throw new TypeError("Transaction client cannot process Booking no-show");

  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM \`Booking\` WHERE id = ${bookingId} FOR UPDATE
  `);
  const booking = await tx.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, status: true, createdAt: true },
  });
  if (!booking || booking.status !== "PENDING" || booking.createdAt > cutoff)
    return { transitioned: false, reason: "INELIGIBLE" };

  const successfulPayment = await tx.payment.findFirst({
    where: {
      status: "SUCCESS",
      type: { in: [...COLLECTION_PAYMENT_TYPES] },
      invoice: { bookingId },
    },
    select: { id: true },
  });
  if (successfulPayment) return { transitioned: false, reason: "SUCCESS_PAYMENT" };

  const pendingPayment = await tx.payment.findFirst({
    where: {
      status: "PENDING",
      type: { not: "REFUND" },
      invoice: { bookingId },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true, expiredAt: true },
  });
  if (pendingPayment && (
    (pendingPayment.expiredAt && pendingPayment.expiredAt > now)
    || (!pendingPayment.expiredAt && pendingPayment.createdAt > cutoff)
  )) return { transitioned: false, reason: "PAYMENT_GRACE_ACTIVE" };

  const result = await tx.booking.updateMany({
    where: { id: bookingId, status: "PENDING" },
    data: { status: "NO_SHOW" },
  });
  return result.count === 1
    ? { transitioned: true, reason: "EXPIRED_UNPAID" }
    : { transitioned: false, reason: "STATE_CHANGED" };
}

export async function transitionPaidConfirmedBookingOverdue(tx, { bookingId, hotelToday }) {
  if (!tx?.$queryRaw || !tx?.booking?.findUnique || !tx?.booking?.updateMany || !tx?.payment?.findFirst)
    throw new TypeError("Transaction client cannot process overdue Booking");
  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM \`Booking\` WHERE id = ${bookingId} FOR UPDATE
  `);
  const booking = await tx.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, status: true, checkOut: true },
  });
  if (!booking || booking.status !== "CONFIRMED" || booking.checkOut >= hotelToday)
    return { transitioned: false, reason: "INELIGIBLE" };
  const successfulCollection = await tx.payment.findFirst({
    where: {
      status: "SUCCESS",
      type: { in: [...COLLECTION_PAYMENT_TYPES] },
      invoice: { bookingId },
    },
    select: { id: true },
  });
  if (!successfulCollection)
    return { transitioned: false, reason: "NO_SUCCESS_COLLECTION_PAYMENT" };
  const result = await tx.booking.updateMany({
    where: { id: bookingId, status: "CONFIRMED", checkOut: { lt: hotelToday } },
    data: { status: "OVERDUE" },
  });
  return result.count === 1
    ? { transitioned: true, reason: "PAID_STAY_OVERDUE" }
    : { transitioned: false, reason: "STATE_CHANGED" };
}

export async function expirePendingBookings({ client, now, graceMinutes, log }) {
  const cutoff = bookingPaymentCutoff(now, graceMinutes);
  const candidates = await client.booking.findMany({
    where: {
      status: "PENDING",
      createdAt: { lte: cutoff },
      OR: [
        { invoice: { is: null } },
        { invoice: { is: { payments: { none: {
          status: "SUCCESS",
          type: { in: [...COLLECTION_PAYMENT_TYPES] },
        } } } } },
      ],
    },
    select: { id: true, bookingCode: true },
    orderBy: { id: "asc" },
  });
  let transitioned = 0;
  let skipped = 0;
  let failed = 0;
  for (const candidate of candidates) {
    try {
      const result = await client.$transaction((tx) => transitionExpiredPendingBooking(tx, {
        bookingId: candidate.id,
        cutoff,
        now,
      }));
      if (result.transitioned) transitioned += 1;
      else skipped += 1;
    } catch (error) {
      failed += 1;
      log.error(
        { err: error, bookingId: candidate.id, bookingCode: candidate.bookingCode },
        "Booking no-show transition failed",
      );
    }
  }
  const summary = { cutoff, candidates: candidates.length, transitioned, skipped, failed };
  log.info(summary, "Booking no-show sweep completed");
  return summary;
}

export async function markPaidBookingsOverdue({ client, now, log }) {
  const hotelToday = overdueHotelToday(now);
  const candidates = await client.booking.findMany({
    where: {
      status: "CONFIRMED",
      checkOut: { lt: hotelToday },
      invoice: { is: { payments: { some: {
        status: "SUCCESS",
        type: { in: [...COLLECTION_PAYMENT_TYPES] },
      } } } },
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  let transitioned = 0;
  let skipped = 0;
  let failed = 0;
  for (const candidate of candidates) {
    try {
      const result = await client.$transaction((tx) => transitionPaidConfirmedBookingOverdue(tx, {
        bookingId: candidate.id,
        hotelToday,
      }));
      if (result.transitioned) {
        transitioned += 1;
        log.info({ bookingId: candidate.id, outcome: result.reason }, "Booking marked overdue");
      } else skipped += 1;
    } catch (error) {
      failed += 1;
      log.error({ err: error, bookingId: candidate.id }, "Booking overdue transition failed");
    }
  }
  const summary = { hotelToday, candidates: candidates.length, transitioned, skipped, failed };
  log.info(summary, "Booking overdue sweep completed");
  return summary;
}
