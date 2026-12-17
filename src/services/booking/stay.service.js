import { Prisma } from "@prisma/client";
import { selectAvailableHousekeepingStaff } from "../housekeeping.service.js";
import { calculateLateCheckOutCharge, loadBookingPolicy } from "./policy.service.js";
import {
  calculateStayNights,
  recalculateInvoice,
  calculateInvoiceTaxes,
  calculateInvoiceTotals,
  getSuccessfulPaidAmountByTypes,
  toMoney,
} from "../invoice.service.js";
import { bookingReadInclude } from "../../presenters/booking.presenter.js";
import { parseBookingId } from "../../validators/booking.validator.js";

export class BookingCheckInError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BookingCheckInError";
    this.code = code;
  }
}

export function calculateCheckInFinancials(invoice) {
  if (!invoice)
    throw new BookingCheckInError("INVOICE_NOT_FOUND", "Invoice not found");
  const roomAmount = (invoice.items || [])
    .filter((item) => item.type === "ROOM")
    .reduce(
      (total, item) =>
        total.plus(toMoney(item.unitPrice, "invoiceItem.unitPrice").times(item.quantity)),
      toMoney(0),
    )
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  // Room charge after discounts, plus the service charge and VAT on it.
  const requiredRoomAmount = calculateInvoiceTaxes(
    Prisma.Decimal.max(
      roomAmount.minus(toMoney(invoice.discountAmount, "invoice.discountAmount")),
      0,
    ).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
    invoice.taxRates ?? null,
  ).total;
  const successfulRoomPayment = getSuccessfulPaidAmountByTypes(
    invoice.payments || [],
    ["DEPOSIT", "ROOM_PAYMENT"],
  );
  return {
    roomAmount,
    requiredRoomAmount,
    successfulRoomPayment,
    eligible: successfulRoomPayment.greaterThanOrEqualTo(requiredRoomAmount),
  };
}

export async function checkInBookingInTransaction(tx, bookingId) {
  const id = parseBookingId(bookingId);
  if (
    !tx?.$queryRaw ||
    !tx?.booking?.findFirst ||
    !tx?.booking?.update ||
    !tx?.room?.findFirst ||
    !tx?.room?.update ||
    !tx?.invoice?.update
  ) {
    throw new BookingCheckInError(
      "INVALID_TRANSACTION_CLIENT",
      "Transaction client cannot check in Booking",
    );
  }

  // Lifecycle lock order is Booking -> Room -> dependent Invoice/Payment reads.
  await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${id} FOR UPDATE`;
  const lockedBooking = await tx.booking.findFirst({
    where: { id, status: { not: "NO_SHOW" } },
    select: { id: true, roomId: true, status: true },
  });
  if (!lockedBooking)
    throw new BookingCheckInError("BOOKING_NOT_FOUND", "Booking not found");
  if (!["CONFIRMED", "OVERDUE"].includes(lockedBooking.status))
    throw new BookingCheckInError("INVALID_BOOKING_STATUS", "Invalid booking status");

  await tx.$queryRaw`SELECT id FROM Room WHERE id = ${lockedBooking.roomId} FOR UPDATE`;
  const room = await tx.room.findFirst({
    where: { id: lockedBooking.roomId, isActive: true },
    select: { id: true, status: true },
  });
  if (!room)
    throw new BookingCheckInError("ROOM_NOT_FOUND", "Room not found");

  const booking = await tx.booking.findFirst({
    where: { id },
    include: bookingReadInclude,
  });
  if (!booking?.invoice)
    throw new BookingCheckInError("INVOICE_NOT_FOUND", "Invoice not found");

  const financials = calculateCheckInFinancials(booking.invoice);
  if (!financials.eligible)
    throw new BookingCheckInError(
      "ROOM_PAYMENT_REQUIRED_FOR_CHECKIN",
      "Room payment required for check-in",
    );

  await tx.room.update({ where: { id: room.id }, data: { status: "OCCUPIED_CLEAN" } });
  await tx.invoice.update({ where: { id: booking.invoice.id }, data: { status: "ACTIVE" } });
  return tx.booking.update({
    where: { id },
    data: { status: "CHECKED_IN" },
    include: bookingReadInclude,
  });
}

export function checkInBooking(client, bookingId) {
  if (!client?.$transaction)
    throw new BookingCheckInError(
      "INVALID_PRISMA_CLIENT",
      "Prisma client cannot open a Booking check-in transaction",
    );
  return client.$transaction((tx) => checkInBookingInTransaction(tx, bookingId));
}

export function mapBookingCheckInError(error) {
  const statuses = {
    INVALID_ID: 400,
    BOOKING_NOT_FOUND: 404,
    INVALID_BOOKING_STATUS: 400,
    INVOICE_NOT_FOUND: 404,
    ROOM_PAYMENT_REQUIRED_FOR_CHECKIN: 400,
    ROOM_NOT_FOUND: 404,
  };
  return {
    status: statuses[error?.code] || 500,
    message: statuses[error?.code] ? error.message : "Internal server error",
  };
}

export class BookingCheckOutError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BookingCheckOutError";
    this.code = code;
  }
}

export function calculateCheckOutFinancials(invoice) {
  if (!invoice)
    throw new BookingCheckOutError("INVOICE_NOT_FOUND", "Invoice not found");
  const totals = calculateInvoiceTotals({
    items: invoice.items || [],
    discountAmount: invoice.discountAmount,
    payments: invoice.payments || [],
    taxRates: invoice.taxRates ?? null,
  });
  return {
    ...totals,
    eligible: totals.successfulPaidAmount.greaterThanOrEqualTo(totals.payableAmount),
  };
}

export async function checkOutBookingInTransaction(tx, bookingId, now = new Date()) {
  const id = parseBookingId(bookingId);
  if (
    !tx?.$queryRaw || !tx?.booking?.findFirst || !tx?.booking?.update ||
    !tx?.room?.findFirst || !tx?.room?.update || !tx?.invoice?.findUnique ||
    !tx?.invoice?.update || !tx?.housekeepingTask?.findFirst ||
    !tx?.housekeepingTask?.create
  ) {
    throw new BookingCheckOutError(
      "INVALID_TRANSACTION_CLIENT",
      "Transaction client cannot check out Booking",
    );
  }

  // Lifecycle lock order is Booking -> Room -> Invoice -> dependent reads.
  await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${id} FOR UPDATE`;
  const lockedBooking = await tx.booking.findFirst({
    where: { id, status: { not: "NO_SHOW" } },
    select: { id: true, roomId: true, status: true },
  });
  if (!lockedBooking)
    throw new BookingCheckOutError("BOOKING_NOT_FOUND", "Booking not found");
  if (lockedBooking.status !== "CHECKED_IN")
    throw new BookingCheckOutError("INVALID_BOOKING_STATUS", "Invalid booking status");

  await tx.$queryRaw`SELECT id FROM Room WHERE id = ${lockedBooking.roomId} FOR UPDATE`;
  const room = await tx.room.findFirst({
    where: { id: lockedBooking.roomId, isActive: true },
    select: { id: true, status: true },
  });
  if (!room)
    throw new BookingCheckOutError("ROOM_NOT_FOUND", "Room not found");

  const invoiceRows = await tx.$queryRaw`
    SELECT id FROM Invoice WHERE booking_id = ${id} FOR UPDATE
  `;
  const invoiceId = Number(invoiceRows?.[0]?.id);
  if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0)
    throw new BookingCheckOutError("INVOICE_NOT_FOUND", "Invoice not found");

  const policy = await loadBookingPolicy(tx);
  const inspection = policy.requireInspectionBeforeCheckout === false
    ? { id: null }
    : await tx.housekeepingTask.findFirst({
      where: { bookingId: id, type: "INSPECTION", status: "DONE" },
      select: { id: true },
    });
  if (!inspection)
    throw new BookingCheckOutError(
      "INSPECTION_TASK_REQUIRED_FOR_CHECKOUT",
      "Inspection task must be completed before checkout",
    );

  const invoice = await tx.invoice.findUnique({
    where: { id: invoiceId },
    include: { items: true, payments: true },
  });
  if (!invoice)
    throw new BookingCheckOutError("INVOICE_NOT_FOUND", "Invoice not found");
  const totals = calculateCheckOutFinancials(invoice);
  if (!totals.eligible)
    throw new BookingCheckOutError("INVOICE_NOT_FULLY_PAID", "Invoice is not fully paid");

  const duplicateCleaning = await tx.housekeepingTask.findFirst({
    where: {
      bookingId: id,
      roomId: room.id,
      type: "CLEANING",
      status: { in: ["PENDING", "IN_PROGRESS"] },
    },
    select: { id: true },
  });
  if (duplicateCleaning)
    throw new BookingCheckOutError(
      "HOUSEKEEPING_TASK_ALREADY_EXISTS",
      "Housekeeping task already exists",
    );

  const { staffId, workDate } = await selectAvailableHousekeepingStaff(tx, now, {
    lockCandidates: true,
  });

  await tx.room.update({ where: { id: room.id }, data: { status: "VACANT_DIRTY" } });
  await tx.invoice.update({
    where: { id: invoice.id },
    data: {
      status: "DONE",
      subtotal: totals.subtotal,
      remainingAmount: toMoney(0),
      paidAt: now,
    },
  });
  await tx.housekeepingTask.create({
    data: {
      bookingId: id,
      roomId: room.id,
      type: "CLEANING",
      status: "PENDING",
      workDate,
      ...(staffId == null ? {} : { staffId }),
    },
  });
  return tx.booking.update({
    where: { id },
    data: { status: "CHECKED_OUT" },
    include: bookingReadInclude,
  });
}

export function checkOutBooking(client, bookingId, now = new Date()) {
  if (!client?.$transaction)
    throw new BookingCheckOutError(
      "INVALID_PRISMA_CLIENT",
      "Prisma client cannot open a Booking checkout transaction",
    );
  return client.$transaction((tx) => checkOutBookingInTransaction(tx, bookingId, now));
}

export function mapBookingCheckOutError(error) {
  const statuses = {
    INVALID_ID: 400,
    BOOKING_NOT_FOUND: 404,
    INVALID_BOOKING_STATUS: 400,
    INVOICE_NOT_FOUND: 404,
    INSPECTION_TASK_REQUIRED_FOR_CHECKOUT: 400,
    INVOICE_NOT_FULLY_PAID: 400,
    ROOM_NOT_FOUND: 404,
    HOUSEKEEPING_TASK_ALREADY_EXISTS: 400,
  };
  return {
    status: statuses[error?.code] || 500,
    message: statuses[error?.code] ? error.message : "Internal server error",
  };
}

// ---------------------------------------------------------------------------
// Late check-out fee (booking policy: lateCheckOut)
// ---------------------------------------------------------------------------

export const LATE_CHECKOUT_FEE_DESCRIPTION = "Phụ thu trả phòng muộn";

export class LateCheckOutError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "LateCheckOutError";
    this.code = code;
    this.status = status;
  }
}

function nightlyRoomRate(invoice, booking) {
  const roomItems = (invoice.items || []).filter((item) => item.type === "ROOM");
  const amount = roomItems.reduce(
    (total, item) => total.plus(toMoney(item.unitPrice, "invoiceItem.unitPrice").times(item.quantity)),
    toMoney(0),
  );
  const nights = Math.max(1, calculateStayNights(booking.checkIn, booking.checkOut));
  return amount.dividedBy(nights).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
}

async function loadLateCheckOutContext(tx, bookingId) {
  const id = parseBookingId(bookingId);
  const booking = await tx.booking.findFirst({
    where: { id },
    select: { id: true, status: true, checkIn: true, checkOut: true, invoice: { include: { items: true } } },
  });
  if (!booking) throw new LateCheckOutError("BOOKING_NOT_FOUND", "Không tìm thấy đặt phòng", 404);
  if (!booking.invoice) throw new LateCheckOutError("INVOICE_NOT_FOUND", "Không tìm thấy hoá đơn", 404);
  return booking;
}

function presentLateCheckOut(charge, existing) {
  return {
    tier: charge.tier,
    percent: charge.percent,
    nightlyRate: Number(charge.nightlyRate),
    amount: Number(charge.amount),
    checkOutAt: charge.checkOutAt,
    feeUntil: charge.feeUntil,
    fullNightAt: charge.fullNightAt,
    appliedItemId: existing?.id ?? null,
    appliedAmount: existing ? Number(existing.totalPrice) : 0,
  };
}

/** What a check-out now would cost in late fees, and whether a fee is already on the invoice. */
export async function previewLateCheckOut(client, bookingId, now = new Date()) {
  const booking = await loadLateCheckOutContext(client, bookingId);
  const policy = await loadBookingPolicy(client);
  const charge = calculateLateCheckOutCharge({
    checkOut: booking.checkOut, now, nightlyRate: nightlyRoomRate(booking.invoice, booking), policy,
  });
  const existing = booking.invoice.items.find((item) => item.type === "FEE" && item.description === LATE_CHECKOUT_FEE_DESCRIPTION);
  return presentLateCheckOut(charge, existing);
}

/** Adds (or updates) the late check-out fee line on the invoice for a guest still in house. */
export function applyLateCheckOutFee(client, bookingId, now = new Date()) {
  return client.$transaction(async (tx) => {
    const id = parseBookingId(bookingId);
    await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${id} FOR UPDATE`;
    const booking = await loadLateCheckOutContext(tx, id);
    if (booking.status !== "CHECKED_IN")
      throw new LateCheckOutError("INVALID_BOOKING_STATUS", "Chỉ tính phí trả muộn cho khách đang ở");
    const policy = await loadBookingPolicy(tx);
    const charge = calculateLateCheckOutCharge({
      checkOut: booking.checkOut, now, nightlyRate: nightlyRoomRate(booking.invoice, booking), policy,
    });
    if (charge.tier === "NONE" || charge.amount.lessThanOrEqualTo(0))
      throw new LateCheckOutError("NO_LATE_CHECKOUT_FEE", "Chưa quá giờ trả phòng, không có phí trả muộn");
    const existing = booking.invoice.items.find((item) => item.type === "FEE" && item.description === LATE_CHECKOUT_FEE_DESCRIPTION);
    const data = { unitPrice: charge.amount, totalPrice: charge.amount, quantity: 1 };
    const item = existing
      ? await tx.invoiceItem.update({ where: { id: existing.id }, data })
      : await tx.invoiceItem.create({
        data: { invoiceId: booking.invoice.id, type: "FEE", description: LATE_CHECKOUT_FEE_DESCRIPTION, ...data },
      });
    await recalculateInvoice(tx, booking.invoice.id);
    return presentLateCheckOut(charge, item);
  });
}

export function mapLateCheckOutError(error) {
  if (error instanceof LateCheckOutError) return { status: error.status, message: error.message };
  if (error?.code === "INVALID_ID") return { status: 400, message: error.message };
  return { status: 500, message: "Internal server error" };
}
