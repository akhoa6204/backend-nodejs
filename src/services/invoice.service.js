import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { COLLECTION_PAYMENT_TYPES, isCollectionPaymentType } from "../constants/payment.constants.js";
import { prisma } from "../config/prisma.js";
import { INVOICE_DETAIL_SELECT, presentInvoice } from "../presenters/invoice.presenter.js";
import { AppError } from "../utils/app-error.js";

const MONEY_SCALE = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

export class InvoiceDomainError extends Error {
  constructor(code, message, cause) {
    super(message, cause ? { cause } : undefined);
    this.name = "InvoiceDomainError";
    this.code = code;
  }
}

export function toMoney(value, field = "amount") {
  try {
    const amount = new Prisma.Decimal(value ?? 0);
    if (!amount.isFinite()) throw new Error("not finite");
    return amount.toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
  } catch (error) {
    throw new InvoiceDomainError("INVALID_MONEY", `${field} must be a finite decimal`, error);
  }
}

export function generateInvoiceCode({ now = Date.now(), entropy } = {}) {
  const timestamp = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0)
    throw new InvoiceDomainError("INVALID_INVOICE_CODE_TIME", "Invoice code time is invalid");

  const suffix = String(entropy ?? randomBytes(6).toString("hex"))
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 12);
  if (!suffix)
    throw new InvoiceDomainError("INVALID_INVOICE_CODE_ENTROPY", "Invoice code entropy is invalid");

  return `INV_${timestamp}_${suffix.toUpperCase()}`;
}

function calendarDay(value, field) {
  const source = value instanceof Date ? value.toISOString() : String(value ?? "");
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(source);
  if (!match) throw new InvoiceDomainError("INVALID_STAY_DATE", `${field} must be a calendar date`);

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const epoch = Date.UTC(year, month - 1, day);
  const parsed = new Date(epoch);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) throw new InvoiceDomainError("INVALID_STAY_DATE", `${field} must be a valid calendar date`);
  return epoch;
}

export function calculateStayNights(checkInDate, checkOutDate) {
  const checkIn = calendarDay(checkInDate, "checkInDate");
  const checkOut = calendarDay(checkOutDate, "checkOutDate");
  const nights = (checkOut - checkIn) / DAY_MS;
  if (!Number.isSafeInteger(nights) || nights <= 0)
    throw new InvoiceDomainError("INVALID_BOOKING_DATE", "Check-out date must be after check-in date");
  return nights;
}

export function getSuccessfulPaidAmount(payments = [], types) {
  const acceptedTypes = new Set(types ?? COLLECTION_PAYMENT_TYPES);
  return payments.reduce((total, payment) => {
    if (payment?.status !== "SUCCESS") return total;
    if (!acceptedTypes.has(payment.type)) return total;
    return total.plus(toMoney(payment.amount, "payment.amount"));
  }, toMoney(0));
}

export function getSuccessfulPaidAmountByTypes(payments, types) {
  return getSuccessfulPaidAmount(payments, types);
}

function sumPayments(payments, predicate) {
  return payments.reduce((total, payment) => (
    predicate(payment)
      ? total.plus(toMoney(payment.amount, "payment.amount"))
      : total
  ), toMoney(0)).toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
}

export function calculatePaymentAccounting(payments = []) {
  const grossCollected = sumPayments(
    payments,
    (payment) => payment?.status === "SUCCESS"
      && isCollectionPaymentType(payment.type),
  );
  const refundedAmount = sumPayments(
    payments,
    (payment) => payment?.type === "REFUND" && payment.status === "SUCCESS",
  );
  const reservedRefund = sumPayments(
    payments,
    (payment) => payment?.type === "REFUND" && payment.status === "PENDING",
  );
  const netPaid = grossCollected.minus(refundedAmount)
    .toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
  return { grossCollected, refundedAmount, reservedRefund, netPaid };
}

/**
 * Rates copied from the taxFee settings when an invoice is created, so later
 * settings changes never alter an issued invoice. Null means no service charge
 * and no VAT (invoices created before taxes were applied).
 */
export function buildTaxRatesSnapshot(taxFee) {
  if (!taxFee) return null;
  return {
    serviceChargePercent: Number(taxFee.serviceChargePercent) || 0,
    vatPercent: Number(taxFee.vatPercent) || 0,
    vatBase: taxFee.vatBase === "AMOUNT" ? "AMOUNT" : "AMOUNT_PLUS_SERVICE",
    roundingUnit: Number(taxFee.roundingUnit) > 0 ? Number(taxFee.roundingUnit) : 1,
  };
}

function roundToUnit(value, unit) {
  return value.dividedBy(unit).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).times(unit)
    .toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
}

/** Service charge and VAT on an amount that is already net of discounts. */
export function calculateInvoiceTaxes(netAmount, taxRates) {
  const base = toMoney(netAmount, "netAmount");
  if (!taxRates) return { serviceCharge: toMoney(0), taxAmount: toMoney(0), total: base };
  const unit = new Prisma.Decimal(taxRates.roundingUnit || 1);
  const serviceCharge = roundToUnit(base.times(taxRates.serviceChargePercent || 0).dividedBy(100), unit);
  const vatBase = taxRates.vatBase === "AMOUNT" ? base : base.plus(serviceCharge);
  const taxAmount = roundToUnit(vatBase.times(taxRates.vatPercent || 0).dividedBy(100), unit);
  return { serviceCharge, taxAmount, total: base.plus(serviceCharge).plus(taxAmount) };
}

export function calculateInvoiceTotals({ items = [], discountAmount = 0, payments = [], taxRates = null }) {
  const subtotal = items.reduce((total, item) => {
    const quantity = new Prisma.Decimal(item?.quantity ?? 0);
    if (!quantity.isInteger() || quantity.isNegative())
      throw new InvoiceDomainError("INVALID_INVOICE_ITEM_QUANTITY", "Invoice item quantity is invalid");
    return total.plus(toMoney(item?.unitPrice, "invoiceItem.unitPrice").times(quantity));
  }, toMoney(0)).toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);

  const exemptAmount = items.filter((item) => item?.taxExempt).reduce(
    (total, item) => total.plus(toMoney(item?.unitPrice, "invoiceItem.unitPrice").times(item?.quantity ?? 0)),
    toMoney(0),
  ).toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
  const normalizedDiscount = toMoney(discountAmount, "discountAmount");
  const netAmount = Prisma.Decimal.max(subtotal.minus(normalizedDiscount), 0)
    .toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
  // Service charge and VAT apply to everything except tax-exempt items (compensation).
  const taxableAmount = Prisma.Decimal.max(netAmount.minus(exemptAmount), 0);
  const taxes = calculateInvoiceTaxes(taxableAmount, taxRates);
  const { serviceCharge, taxAmount } = taxes;
  const payableAmount = netAmount.plus(serviceCharge).plus(taxAmount)
    .toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
  const accounting = calculatePaymentAccounting(payments);
  const remainingAmount = Prisma.Decimal.max(payableAmount.minus(accounting.grossCollected), 0)
    .toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);

  return {
    subtotal,
    discountAmount: normalizedDiscount,
    netAmount,
    exemptAmount,
    serviceCharge,
    taxAmount,
    payableAmount,
    ...accounting,
    // Compatibility name used by existing Booking gates. It now means gross
    // successful customer collections and never includes REFUND.
    successfulPaidAmount: accounting.grossCollected,
    remainingAmount,
  };
}

function snapshot(promotion, discountAmount) {
  if (!promotion) return null;
  if (promotion.id == null || !promotion.name || !promotion.discountType || promotion.discountValue == null)
    throw new InvoiceDomainError("INVALID_PROMOTION_SNAPSHOT", "Applied promotion snapshot is incomplete");
  return {
    promotionId: Number(promotion.id),
    promotionCode: promotion.code == null ? null : String(promotion.code),
    promotionName: String(promotion.name),
    discountType: promotion.discountType,
    discountValue: toMoney(promotion.discountValue, "promotion.discountValue"),
    discountAmount: toMoney(discountAmount, "promotion.discountAmount"),
  };
}

export function buildInvoicePromotionSnapshots(pricing = {}) {
  return [
    snapshot(pricing.manualPromotion, pricing.promotionDiscount ?? 0),
    snapshot(pricing.autoPromotion, pricing.autoDiscount ?? 0),
  ].filter(Boolean);
}

export async function createInvoicePromotionSnapshots(tx, invoiceId, pricing) {
  if (!tx?.invoicePromotion?.createMany)
    throw new InvoiceDomainError("INVALID_TRANSACTION_CLIENT", "Transaction client cannot create InvoicePromotion records");
  const snapshots = buildInvoicePromotionSnapshots(pricing);
  if (!snapshots.length) return [];
  await tx.invoicePromotion.createMany({
    data: snapshots.map((item) => ({ invoiceId: Number(invoiceId), ...item })),
  });
  return snapshots;
}

export async function createRoomInvoiceItem(tx, { invoiceId, nights, unitPrice, description = null, promotionId = null }) {
  if (!tx?.invoiceItem?.create)
    throw new InvoiceDomainError("INVALID_TRANSACTION_CLIENT", "Transaction client cannot create InvoiceItem records");
  if (!Number.isSafeInteger(nights) || nights <= 0)
    throw new InvoiceDomainError("INVALID_INVOICE_ITEM_QUANTITY", "ROOM item nights must be positive");
  const price = toMoney(unitPrice, "room.unitPrice");
  const totalPrice = price.times(nights).toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
  return tx.invoiceItem.create({
    data: {
      invoiceId: Number(invoiceId), type: "ROOM", description, quantity: nights,
      unitPrice: price, totalPrice,
      ...(promotionId == null ? {} : { promotionId: Number(promotionId) }),
    },
  });
}

function isUniqueConstraintError(error) {
  return error?.code === "P2002";
}

export async function createBookingInvoice(tx, {
  bookingId,
  nights,
  roomBasePrice,
  pricing,
  issuedAt = new Date(),
  invoiceCode = generateInvoiceCode(),
  roomDescription = null,
  taxRates = null,
}) {
  if (!tx?.invoice?.create)
    throw new InvoiceDomainError("INVALID_TRANSACTION_CLIENT", "Transaction client cannot create Invoice records");
  if (!pricing)
    throw new InvoiceDomainError("INVALID_PRICING_RESULT", "Pricing result is required");

  const subtotal = toMoney(pricing.subtotal, "pricing.subtotal");
  const discountAmount = toMoney(pricing.totalDiscount ?? pricing.discountAmount ?? 0, "pricing.totalDiscount");
  const netAmount = toMoney(
    pricing.finalTotal ?? Prisma.Decimal.max(subtotal.minus(discountAmount), 0),
    "pricing.finalTotal",
  );
  const { serviceCharge, taxAmount, total: remainingAmount } = calculateInvoiceTaxes(netAmount, taxRates);
  const roomTotal = toMoney(roomBasePrice, "roomBasePrice").times(nights)
    .toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
  if (!roomTotal.equals(subtotal))
    throw new InvoiceDomainError("INCONSISTENT_PRICING_RESULT", "ROOM item total does not match pricing subtotal");

  let invoice;
  try {
    invoice = await tx.invoice.create({
      data: {
        bookingId: Number(bookingId), invoiceCode, status: "PENDING", subtotal,
        discountAmount, remainingAmount, issuedAt,
        // Transitional mirrors for existing Invoice consumers. Future Booking
        // calculations treat the Java-compatible fields and Payment rows as authoritative.
        discount: discountAmount, tax: taxAmount, serviceCharge, paidAmount: toMoney(0),
        ...(taxRates ? { taxRates } : {}),
      },
    });
  } catch (error) {
    if (isUniqueConstraintError(error))
      throw new InvoiceDomainError("INVOICE_CODE_CONFLICT", "Invoice code already exists", error);
    throw error;
  }

  const primaryPromotion = pricing.manualPromotion ?? pricing.autoPromotion;
  const roomItem = await createRoomInvoiceItem(tx, {
    invoiceId: invoice.id, nights, unitPrice: roomBasePrice,
    description: roomDescription,
    promotionId: primaryPromotion?.id ?? null,
  });
  const promotionSnapshots = await createInvoicePromotionSnapshots(tx, invoice.id, pricing);
  return { invoice, roomItem, promotionSnapshots };
}

export async function recalculateInvoice(tx, invoiceId) {
  if (!tx?.invoice?.findUnique || !tx?.invoice?.update)
    throw new InvoiceDomainError("INVALID_TRANSACTION_CLIENT", "Transaction client cannot recalculate Invoice records");
  const invoice = await tx.invoice.findUnique({
    where: { id: Number(invoiceId) },
    include: { items: true, payments: true },
  });
  if (!invoice) throw new InvoiceDomainError("INVOICE_NOT_FOUND", "Invoice not found");
  const totals = calculateInvoiceTotals({
    items: invoice.items,
    discountAmount: invoice.discountAmount,
    payments: invoice.payments,
    taxRates: invoice.taxRates ?? null,
  });
  const updated = await tx.invoice.update({
    where: { id: invoice.id },
    data: {
      subtotal: totals.subtotal,
      serviceCharge: totals.serviceCharge,
      tax: totals.taxAmount,
      remainingAmount: totals.remainingAmount,
      // Transitional cache only; Payment rows remain authoritative.
      paidAmount: totals.successfulPaidAmount,
    },
  });
  return { invoice: updated, ...totals };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function parseInvoiceIdOrThrow(rawId) {
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError("INVALID_INVOICE_ID", "Invoice id must be a positive integer", 400);
  }
  return id;
}

export async function getCustomerInvoice(userId, rawId) {
  const id = parseInvoiceIdOrThrow(rawId);
  const invoice = await prisma.invoice.findFirst({
    where: { id, booking: { customer: { userId: Number(userId) } } },
    select: INVOICE_DETAIL_SELECT,
  });
  if (!invoice) throw new AppError("INVOICE_NOT_FOUND", "Invoice not found", 404);
  return presentInvoice(invoice);
}

export async function getInvoice(rawId) {
  const id = parseInvoiceIdOrThrow(rawId);
  const invoice = await prisma.invoice.findUnique({ where: { id }, select: INVOICE_DETAIL_SELECT });
  if (!invoice) throw new AppError("INVOICE_NOT_FOUND", "Invoice không tồn tại", 404);
  return presentInvoice(invoice);
}
