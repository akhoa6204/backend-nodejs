import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { getSettingGroup } from "./setting.service.js";

dayjs.extend(utc);
dayjs.extend(timezone);

export const CASHIER_TIME_ZONE = "Asia/Ho_Chi_Minh";
export const E_INVOICE_SERIES = "1C26TDS";
const COLLECTION_TYPES = ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT"];
const STAYED = ["CHECKED_IN", "CHECKED_OUT", "OVERDUE"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const invalid = (message) => new AppError("INVALID_CASHIER_REQUEST", message, 400);
const money = (value) => Math.round(Number(value ?? 0));
const invoiceGrandTotal = (invoice) =>
  Math.max(0, money(invoice.subtotal) - money(invoice.discountAmount)) + money(invoice.serviceCharge) + money(invoice.tax);

/** Business day in hotel time: "2026-12-12" -> [00:00, 24:00) +07:00. */
export function businessDay(value, now = new Date()) {
  if (value != null && value !== "" && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
    throw invalid("date must be YYYY-MM-DD");
  }
  const start = value ? dayjs.tz(value, CASHIER_TIME_ZONE).startOf("day") : dayjs(now).tz(CASHIER_TIME_ZONE).startOf("day");
  if (!start.isValid() || (value && start.format("YYYY-MM-DD") !== value)) throw invalid("date is not valid");
  return { date: start.format("YYYY-MM-DD"), start: start.toDate(), end: start.add(1, "day").toDate() };
}

const paymentSelect = {
  id: true,
  type: true,
  method: true,
  amount: true,
  status: true,
  paidAt: true,
  createdAt: true,
  refundReason: true,
  refundProcessingStatus: true,
  originalPaymentId: true,
  invoice: {
    select: {
      id: true,
      invoiceCode: true,
      booking: { select: { id: true, bookingCode: true, fullName: true, status: true, room: { select: { name: true } } } },
    },
  },
};

/** One row of the "today's transactions" table, with a cashier-friendly state. */
export function transactionState(payment) {
  if (payment.type === "REFUND") {
    if (payment.status === "SUCCESS") return "REFUNDED";
    if (payment.status === "FAILED") return "FAILED";
    return "REFUND_PENDING";
  }
  if (payment.status === "FAILED") return "FAILED";
  if (payment.status === "PENDING") return payment.method === "TRANSFER" ? "AWAITING_RECONCILIATION" : "PENDING";
  return payment.type === "DEPOSIT" ? "DEPOSIT" : "PAID";
}

function presentTransaction(payment) {
  const booking = payment.invoice?.booking;
  return {
    id: payment.id,
    at: payment.paidAt ?? payment.createdAt,
    invoiceId: payment.invoice?.id ?? null,
    invoiceCode: payment.invoice?.invoiceCode ?? null,
    bookingId: booking?.id ?? null,
    bookingCode: booking?.bookingCode ?? null,
    guestName: booking?.fullName ?? null,
    room: booking?.room?.name ?? null,
    type: payment.type,
    method: payment.method,
    amount: money(payment.amount),
    status: payment.status,
    state: transactionState(payment),
    refundReason: payment.refundReason ?? null,
  };
}

/** Invoices with money still owed by guests who are staying or have left. */
async function loadDebts(client, now) {
  const invoices = await client.invoice.findMany({
    where: { remainingAmount: { gt: 0 }, status: { not: "CANCELLED" }, booking: { status: { in: STAYED } } },
    select: {
      id: true,
      invoiceCode: true,
      remainingAmount: true,
      booking: { select: { id: true, bookingCode: true, fullName: true, status: true, checkOut: true, room: { select: { name: true } } } },
    },
    orderBy: { remainingAmount: "desc" },
  });
  const today = dayjs(now).tz(CASHIER_TIME_ZONE).format("YYYY-MM-DD");
  return invoices.map((invoice) => {
    const checkOut = dayjs(invoice.booking.checkOut).tz(CASHIER_TIME_ZONE).format("YYYY-MM-DD");
    return {
      invoiceId: invoice.id,
      invoiceCode: invoice.invoiceCode,
      bookingId: invoice.booking.id,
      bookingCode: invoice.booking.bookingCode,
      guestName: invoice.booking.fullName,
      room: invoice.booking.room?.name ?? null,
      bookingStatus: invoice.booking.status,
      checkOutDate: checkOut,
      checkOutToday: checkOut === today,
      amount: money(invoice.remainingAmount),
    };
  });
}

/** Cash drawer math for the day: float + cash collected - cash refunded. */
function cashDrawer(payments, openingCash) {
  const cashIn = payments
    .filter((p) => p.method === "CASH" && p.status === "SUCCESS" && COLLECTION_TYPES.includes(p.type))
    .reduce((sum, p) => sum + money(p.amount), 0);
  const cashOut = payments
    .filter((p) => p.method === "CASH" && p.status === "SUCCESS" && p.type === "REFUND")
    .reduce((sum, p) => sum + money(p.amount), 0);
  return { openingCash, cashIn, cashOut, expectedCash: openingCash + cashIn - cashOut };
}

function presentShiftClose(row) {
  if (!row) return null;
  return {
    id: row.id,
    closedAt: row.closedAt,
    closedById: row.closedById ?? null,
    openingCash: money(row.openingCash),
    cashIn: money(row.cashIn),
    cashOut: money(row.cashOut),
    expectedCash: money(row.expectedCash),
    countedCash: money(row.countedCash),
    difference: money(row.difference),
    note: row.note ?? null,
  };
}

async function paymentsOfDay(client, { start, end }) {
  return client.payment.findMany({
    where: { OR: [{ paidAt: { gte: start, lt: end } }, { paidAt: null, createdAt: { gte: start, lt: end } }] },
    select: paymentSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

/** Everything on the cashier page for one business day. */
export async function getCashierDay(query = {}, { client = prisma, now = new Date() } = {}) {
  const day = businessDay(query.date, now);
  const [payments, debts, invoiceCount, paymentSettings, lastClose] = await Promise.all([
    paymentsOfDay(client, day),
    loadDebts(client, now),
    client.invoice.count({ where: { issuedAt: { gte: day.start, lt: day.end } } }),
    getSettingGroup("payment", client),
    client.cashierShiftClose.findFirst({ where: { businessDate: new Date(`${day.date}T00:00:00.000Z`) }, orderBy: { closedAt: "desc" } }),
  ]);
  const collected = payments.filter((p) => p.status === "SUCCESS" && COLLECTION_TYPES.includes(p.type));
  const byMethod = {};
  for (const method of ["TRANSFER", "CARD", "CASH"]) {
    const rows = collected.filter((p) => p.method === method);
    byMethod[method] = {
      amount: rows.reduce((sum, p) => sum + money(p.amount), 0),
      count: rows.length,
      pending: payments.filter((p) => p.method === method && p.status === "PENDING" && p.type !== "REFUND").length,
    };
  }
  const others = collected.filter((p) => !["TRANSFER", "CARD", "CASH"].includes(p.method));
  byMethod.TRANSFER.amount += others.reduce((sum, p) => sum + money(p.amount), 0);
  byMethod.TRANSFER.count += others.length;
  const refunds = payments.filter((p) => p.type === "REFUND");
  return {
    date: day.date,
    collected: { amount: collected.reduce((sum, p) => sum + money(p.amount), 0), count: collected.length },
    byMethod,
    outstanding: { amount: debts.reduce((sum, d) => sum + d.amount, 0), count: debts.length },
    counts: { transactions: payments.filter((p) => p.type !== "REFUND").length, invoices: invoiceCount, refunds: refunds.length },
    transactions: payments.map(presentTransaction),
    debts,
    drawer: cashDrawer(payments, money(paymentSettings.cashFloat)),
    allowedCashVariance: money(paymentSettings.allowedCashVariance),
    shiftClose: presentShiftClose(lastClose),
  };
}

/**
 * Finds a booking by code (or invoice code) for the receipt and refund
 * dialogs: what is still owed and which payments can still be refunded.
 */
export async function lookupCashierBooking(query = {}, { client = prisma } = {}) {
  const q = typeof query.q === "string" ? query.q.trim() : "";
  if (q.length < 3) throw invalid("q must have at least 3 characters");
  const bookings = await client.booking.findMany({
    where: { OR: [{ bookingCode: { contains: q } }, { fullName: { contains: q } }, { invoice: { is: { invoiceCode: { contains: q } } } }] },
    select: {
      id: true,
      bookingCode: true,
      fullName: true,
      status: true,
      updatedAt: true,
      room: { select: { name: true } },
      invoice: {
        select: {
          id: true,
          invoiceCode: true,
          status: true,
          subtotal: true,
          discountAmount: true,
          tax: true,
          serviceCharge: true,
          paidAmount: true,
          remainingAmount: true,
          eInvoice: { select: { number: true } },
          payments: { select: { id: true, type: true, method: true, amount: true, status: true, originalPaymentId: true, paidAt: true } },
        },
      },
    },
    orderBy: { id: "desc" },
    take: 8,
  });
  return bookings.filter((b) => b.invoice).map((booking) => {
    const { invoice } = booking;
    const refunded = (paymentId) => invoice.payments
      .filter((p) => p.type === "REFUND" && p.originalPaymentId === paymentId && p.status !== "FAILED")
      .reduce((sum, p) => sum + money(p.amount), 0);
    return {
      bookingId: booking.id,
      bookingCode: booking.bookingCode,
      guestName: booking.fullName,
      room: booking.room?.name ?? null,
      bookingStatus: booking.status,
      invoiceId: invoice.id,
      invoiceCode: invoice.invoiceCode,
      invoiceStatus: invoice.status,
      total: invoiceGrandTotal(invoice),
      paid: money(invoice.paidAmount),
      remaining: money(invoice.remainingAmount),
      eInvoiceNumber: invoice.eInvoice?.number ?? null,
      refundablePayments: invoice.payments
        .filter((p) => p.status === "SUCCESS" && COLLECTION_TYPES.includes(p.type) && ["CASH", "TRANSFER"].includes(p.method))
        .map((p) => ({ id: p.id, type: p.type, method: p.method, amount: money(p.amount), paidAt: p.paidAt, refundable: money(p.amount) - refunded(p.id) }))
        .filter((p) => p.refundable > 0),
    };
  });
}

export function parseShiftClose(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw invalid("Request body must be an object");
  const unknown = Object.keys(body).filter((key) => !["date", "countedCash", "note"].includes(key));
  if (unknown.length) throw invalid(`Unknown field: ${unknown.join(", ")}`);
  const countedCash = Number(body.countedCash);
  if (!Number.isFinite(countedCash) || countedCash < 0) throw invalid("countedCash must be a non-negative number");
  if (body.note != null && (typeof body.note !== "string" || body.note.length > 255)) throw invalid("note must be a string of at most 255 characters");
  return { date: body.date, countedCash: Math.round(countedCash), note: body.note?.trim() || null };
}

/** Records the counted cash for the day. A difference above the allowed variance needs a note. */
export async function closeCashierShift(body, { client = prisma, now = new Date(), userId = null } = {}) {
  const input = parseShiftClose(body);
  const day = businessDay(input.date, now);
  const [payments, paymentSettings] = await Promise.all([paymentsOfDay(client, day), getSettingGroup("payment", client)]);
  const drawer = cashDrawer(payments, money(paymentSettings.cashFloat));
  const difference = input.countedCash - drawer.expectedCash;
  if (Math.abs(difference) > money(paymentSettings.allowedCashVariance) && !input.note) {
    throw new AppError("CASH_VARIANCE_NOTE_REQUIRED", "Cash count differs from the expected amount; add a note", 400, {
      details: { expectedCash: drawer.expectedCash, difference },
    });
  }
  const row = await client.cashierShiftClose.create({
    data: {
      businessDate: new Date(`${day.date}T00:00:00.000Z`),
      ...drawer,
      countedCash: input.countedCash,
      difference,
      note: input.note,
      closedById: userId,
    },
  });
  return presentShiftClose(row);
}

export function parseEInvoice(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw invalid("Request body must be an object");
  const allowed = ["invoiceId", "buyerType", "buyerName", "taxCode", "address", "email"];
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length) throw invalid(`Unknown field: ${unknown.join(", ")}`);
  const invoiceId = Number(body.invoiceId);
  if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) throw invalid("invoiceId must be a positive integer");
  if (!["PERSONAL", "COMPANY"].includes(body.buyerType)) throw invalid("buyerType must be PERSONAL or COMPANY");
  const str = (value, field, max) => {
    if (value == null || value === "") return null;
    if (typeof value !== "string" || value.trim().length > max) throw invalid(`${field} must be a string of at most ${max} characters`);
    return value.trim() || null;
  };
  const data = {
    invoiceId,
    buyerType: body.buyerType,
    buyerName: str(body.buyerName, "buyerName", 160),
    taxCode: str(body.taxCode, "taxCode", 20)?.replace(/\s/g, "") ?? null,
    address: str(body.address, "address", 255),
    email: str(body.email, "email", 191)?.toLowerCase() ?? null,
  };
  if (data.email && !EMAIL.test(data.email)) throw invalid("email is not valid");
  if (data.buyerType === "COMPANY") {
    if (!data.taxCode || !/^\d{10}(\d{3})?$/.test(data.taxCode.replace(/-/g, ""))) throw invalid("taxCode must have 10 or 13 digits");
    if (!data.buyerName) throw invalid("buyerName (company name) is required");
    if (!data.address) throw invalid("address is required for a company");
  }
  return data;
}

function presentEInvoice(row) {
  return {
    id: row.id,
    invoiceId: row.invoiceId,
    number: row.number,
    series: row.series,
    buyerType: row.buyerType,
    buyerName: row.buyerName,
    taxCode: row.taxCode ?? null,
    address: row.address ?? null,
    email: row.email ?? null,
    amount: money(row.amount),
    issuedAt: row.issuedAt,
  };
}

/** Records the VAT invoice for an invoice, once. Numbers run 0000001, 0000002... */
export async function issueEInvoice(body, { client = prisma, userId = null } = {}) {
  const data = parseEInvoice(body);
  return client.$transaction(async (tx) => {
    const invoice = await tx.invoice.findUnique({
      where: { id: data.invoiceId },
      select: { id: true, status: true, subtotal: true, discountAmount: true, tax: true, serviceCharge: true, booking: { select: { fullName: true } }, eInvoice: { select: { id: true } } },
    });
    if (!invoice) throw new AppError("INVOICE_NOT_FOUND", "Invoice not found", 404);
    if (invoice.eInvoice) throw new AppError("E_INVOICE_EXISTS", "This invoice already has a VAT invoice", 409);
    if (invoice.status === "CANCELLED") throw new AppError("INVOICE_CANCELLED", "Invoice is cancelled", 409);
    const last = await tx.eInvoice.findFirst({ orderBy: { id: "desc" }, select: { number: true } });
    const number = String(Number(last?.number ?? 0) + 1).padStart(7, "0");
    const row = await tx.eInvoice.create({
      data: {
        ...data,
        buyerName: data.buyerName ?? invoice.booking.fullName,
        number,
        series: E_INVOICE_SERIES,
        amount: invoiceGrandTotal(invoice),
        issuedById: userId,
      },
    });
    return presentEInvoice(row);
  });
}
