import { isIP } from "node:net";
import { Prisma } from "@prisma/client";

import { prisma } from "../../config/prisma.js";
import baseLogger from "../../utils/logger.js";
import { mailer } from "./mail.client.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const UNSUITABLE_IMAGE = /(meme|joke|giphy|tenor|\.gif\b)/i;

export const BOOKING_CONFIRMATION_EMAIL_SELECT = Object.freeze({
  id: true,
  bookingCode: true,
  email: true,
  emailLocale: true,
  fullName: true,
  phone: true,
  checkIn: true,
  checkOut: true,
  status: true,
  customer: {
    select: { user: { select: { email: true } } },
  },
  room: {
    select: {
      name: true,
      roomType: {
        select: {
          name: true,
          images: {
            select: { id: true, url: true, alt: true },
            orderBy: { id: "asc" },
          },
        },
      },
    },
  },
  invoice: {
    select: {
      subtotal: true,
      discountAmount: true,
      serviceCharge: true,
      tax: true,
      items: {
        select: {
          type: true,
          quantity: true,
          unitPrice: true,
          service: { select: { name: true } },
        },
      },
      invoicePromotions: {
        select: { promotionName: true },
      },
      payments: {
        select: { amount: true, method: true, status: true, paidAt: true },
        orderBy: { id: "asc" },
      },
    },
  },
});

const logger = baseLogger.child({ module: "BookingConfirmationEmail" });

export async function dispatchBookingConfirmationEmailIfNeeded(
  { newlyConfirmed = false, confirmedBookingId = null } = {},
  { send = sendBookingConfirmationEmail, log = logger } = {},
) {
  if (!newlyConfirmed || !Number.isSafeInteger(confirmedBookingId) || confirmedBookingId <= 0)
    return { outcome: "NOT_REQUIRED", bookingId: confirmedBookingId };

  try {
    return await send(confirmedBookingId);
  } catch (error) {
    log.error({
      bookingId: confirmedBookingId,
      operation: "BOOKING_CONFIRMATION_EMAIL_POST_COMMIT",
      outcome: "FAILED",
      errorType: error?.name,
      errorCode: error?.code,
    }, "Unexpected Booking confirmation email dispatch failure");
    return { outcome: "FAILED", bookingId: confirmedBookingId };
  }
}

function money(value) {
  try {
    const decimal = new Prisma.Decimal(value ?? 0);
    if (!decimal.isFinite()) throw new Error("non-finite money");
    return decimal;
  } catch {
    throw new Error("Invalid persisted monetary value");
  }
}

function nonBlank(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function localHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
  if (isIP(host) === 6) return host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb");
  if (isIP(host) !== 4) return false;
  const [first, second] = host.split(".").map(Number);
  return first === 0 || first === 10 || first === 127 ||
    (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    if (!url.hostname || localHost(url.hostname) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

export function selectSafeRoomImage(images = []) {
  for (const image of images) {
    const url = nonBlank(image?.url);
    const candidate = `${url ?? ""} ${image?.alt ?? ""}`;
    if (!url || UNSUITABLE_IMAGE.test(candidate) || !safeHttpUrl(url)) continue;
    return { url, alt: nonBlank(image.alt) };
  }
  return null;
}

export function buildSafeBookingDetailUrl(origin, booking) {
  if (!booking?.customer || !Number.isSafeInteger(booking.id) || booking.id <= 0) return null;
  const url = safeHttpUrl(nonBlank(origin));
  if (!url) return null;
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/account/bookings/${booking.id}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function dateOnlyParts(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Invalid persisted Booking date");
  return {
    year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(),
  };
}

function dateOnlyEpoch(value) {
  const { year, month, day } = dateOnlyParts(value);
  return Date.UTC(year, month - 1, day);
}

function itemAmount(item) {
  return money(item.unitPrice).times(item.quantity);
}

export function buildBookingConfirmationEmailData(booking, { origin } = {}) {
  if (!booking?.invoice || !booking?.room?.roomType)
    throw new Error("Required Booking confirmation data is missing");

  const roomItems = booking.invoice.items.filter(({ type }) => type === "ROOM");
  const serviceItems = booking.invoice.items.filter(({ type }) => type === "SERVICE");
  const sum = (items) => items.reduce((total, item) => total.plus(itemAmount(item)), money(0));
  const roomSubtotal = sum(roomItems);
  const servicesSubtotal = sum(serviceItems);
  const subtotal = money(booking.invoice.subtotal);
  const discountAmount = money(booking.invoice.discountAmount);
  const otherChargesSubtotal = Prisma.Decimal.max(
    subtotal.minus(roomSubtotal).minus(servicesSubtotal),
    money(0),
  );
  const serviceChargeAmount = money(booking.invoice.serviceCharge ?? 0);
  const taxAmount = money(booking.invoice.tax ?? 0);
  const totalAmount = Prisma.Decimal.max(subtotal.minus(discountAmount), money(0))
    .plus(serviceChargeAmount).plus(taxAmount);
  const successfulPayments = booking.invoice.payments.filter(({ status }) => status === "SUCCESS");
  const confirmationPayment = successfulPayments.reduce((latest, payment) => {
    if (!latest) return payment;
    const currentTime = payment.paidAt ? new Date(payment.paidAt).getTime() : Number.NEGATIVE_INFINITY;
    const latestTime = latest.paidAt ? new Date(latest.paidAt).getTime() : Number.NEGATIVE_INFINITY;
    return currentTime > latestTime ? payment : latest;
  }, null);
  const image = selectSafeRoomImage(booking.room.roomType.images);
  const promotionName = [...new Set(booking.invoice.invoicePromotions
    .map(({ promotionName: name }) => nonBlank(name)).filter(Boolean))].sort().join(", ") || null;

  return {
    bookingId: booking.id,
    bookingCode: booking.bookingCode,
    locale: booking.emailLocale === "EN" ? "EN" : "VI",
    recipientEmail: nonBlank(booking.email) ?? nonBlank(booking.customer?.user?.email),
    guestName: booking.fullName,
    guestPhone: nonBlank(booking.phone),
    roomName: booking.room.name,
    roomTypeName: booking.room.roomType.name,
    roomImageUrl: image?.url ?? null,
    roomImageAlt: image?.alt ?? booking.room.roomType.name,
    checkIn: booking.checkIn,
    checkOut: booking.checkOut,
    numberOfNights: Math.trunc((dateOnlyEpoch(booking.checkOut) - dateOnlyEpoch(booking.checkIn)) / DAY_MS),
    services: serviceItems.filter(({ service }) => service).map((item) => ({
      name: item.service.name, quantity: item.quantity, amount: itemAmount(item),
    })),
    roomSubtotal,
    servicesSubtotal,
    otherChargesSubtotal,
    discountAmount,
    promotionName,
    serviceChargeAmount,
    taxAmount,
    totalAmount,
    amountPaid: successfulPayments.reduce((total, payment) => total.plus(money(payment.amount)), money(0)),
    paymentMethod: confirmationPayment?.method ?? null,
    paymentStatus: confirmationPayment?.status ?? null,
    bookingStatus: booking.status,
    bookingDetailUrl: buildSafeBookingDetailUrl(origin, booking),
  };
}

export async function loadBookingConfirmationEmailData(client, bookingId, { origin } = {}) {
  const id = Number(bookingId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid Booking ID");
  const booking = await client.booking.findUnique({
    where: { id },
    select: BOOKING_CONFIRMATION_EMAIL_SELECT,
  });
  if (!booking) throw new Error("Booking not found");
  return buildBookingConfirmationEmailData(booking, { origin });
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

const COPY = Object.freeze({
  VI: {
    lang: "vi", subject: "Xác nhận đặt phòng • Diamond Sea • {code}", title: "Đặt phòng thành công",
    intro: "Kỳ nghỉ của bạn tại Diamond Sea đã được xác nhận.", code: "Mã đặt phòng", room: "Hạng phòng",
    stay: "Thông tin lưu trú", checkIn: "Nhận phòng", checkOut: "Trả phòng", nights: "Số đêm",
    guest: "Thông tin khách", name: "Họ và tên", email: "Email", phone: "Điện thoại",
    services: "Dịch vụ bổ sung", costs: "Chi tiết chi phí", roomSubtotal: "Tiền phòng",
    servicesSubtotal: "Dịch vụ", other: "Chi phí khác", discount: "Ưu đãi", serviceCharge: "Phí phục vụ", vat: "Thuế VAT", total: "Tổng cộng",
    payment: "Thông tin thanh toán", method: "Phương thức", paymentStatus: "Trạng thái thanh toán",
    paid: "Đã thanh toán", bookingStatus: "Trạng thái đặt phòng", cta: "Xem đặt phòng",
    footer: "Đây là email xác nhận đặt phòng tự động. Vui lòng không trả lời email này.",
  },
  EN: {
    lang: "en", subject: "Booking confirmed • Diamond Sea • {code}", title: "Booking confirmed",
    intro: "Your stay at Diamond Sea is confirmed.", code: "Booking code", room: "Your room",
    stay: "Stay details", checkIn: "Check-in", checkOut: "Check-out", nights: "Nights",
    guest: "Guest details", name: "Name", email: "Email", phone: "Phone",
    services: "Additional services", costs: "Price summary", roomSubtotal: "Room subtotal",
    servicesSubtotal: "Services", other: "Other charges", discount: "Discount", serviceCharge: "Service charge", vat: "VAT", total: "Total",
    payment: "Payment details", method: "Method", paymentStatus: "Payment status",
    paid: "Amount paid", bookingStatus: "Booking status", cta: "View booking",
    footer: "This is an automated booking confirmation email. Please do not reply to this message.",
  },
});

const PAYMENT_METHOD = Object.freeze({
  VI: { CASH: "Tiền mặt", CARD: "Thẻ tín dụng", TRANSFER: "Chuyển khoản ngân hàng", MOMO: "Ví điện tử", ZALOPAY: "Ví điện tử", VNPAY: "Ví điện tử" },
  EN: { CASH: "Cash", CARD: "Credit card", TRANSFER: "Bank transfer", MOMO: "E-wallet", ZALOPAY: "E-wallet", VNPAY: "E-wallet" },
});
const PAYMENT_STATUS = Object.freeze({
  VI: { SUCCESS: "Thành công", PENDING: "Đang chờ", FAILED: "Thất bại" },
  EN: { SUCCESS: "Successful", PENDING: "Pending", FAILED: "Failed" },
});
const BOOKING_STATUS = Object.freeze({
  VI: { PENDING: "Đang chờ", CONFIRMED: "Đã xác nhận", CHECKED_IN: "Đã nhận phòng", CHECKED_OUT: "Đã trả phòng", CANCELLED: "Đã hủy", NO_SHOW: "Không đến", OVERDUE: "Quá hạn xử lý" },
  EN: { PENDING: "Pending", CONFIRMED: "Confirmed", CHECKED_IN: "Checked in", CHECKED_OUT: "Checked out", CANCELLED: "Cancelled", NO_SHOW: "No-show", OVERDUE: "Overdue" },
});

function formatDate(value, locale) {
  const { year, month, day } = dateOnlyParts(value);
  if (locale === "VI") return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`;
  const monthName = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, 1)));
  return `${String(day).padStart(2, "0")} ${monthName} ${year}`;
}

export function formatEmailMoney(value, locale = "VI") {
  const decimal = money(value);
  return `${new Intl.NumberFormat(locale === "EN" ? "en" : "vi", {
    maximumFractionDigits: 0,
  }).format(decimal.toNumber())} VND`;
}

function row(label, value) {
  return `<tr><td style="padding:6px;color:#66716F">${escapeHtml(label)}</td><td style="padding:6px;text-align:right;font-weight:600">${escapeHtml(value)}</td></tr>`;
}

function section(title, rows) {
  return `<section style="padding:20px 28px;border-top:1px solid #E7E7E2"><h2 style="font-size:20px;color:#163B47">${escapeHtml(title)}</h2><table role="presentation" style="width:100%">${rows.join("")}</table></section>`;
}

export function renderBookingConfirmationEmail(data) {
  const locale = data.locale === "EN" ? "EN" : "VI";
  const copy = COPY[locale];
  const serviceRows = data.services.map((service) => row(
    `${service.name}${service.quantity > 1 ? ` × ${service.quantity}` : ""}`,
    formatEmailMoney(service.amount, locale),
  ));
  const costRows = [row(copy.roomSubtotal, formatEmailMoney(data.roomSubtotal, locale))];
  if (money(data.servicesSubtotal).gt(0)) costRows.push(row(copy.servicesSubtotal, formatEmailMoney(data.servicesSubtotal, locale)));
  if (money(data.otherChargesSubtotal).gt(0)) costRows.push(row(copy.other, formatEmailMoney(data.otherChargesSubtotal, locale)));
  if (money(data.discountAmount).gt(0)) costRows.push(row(
    `${copy.discount}${data.promotionName ? ` · ${data.promotionName}` : ""}`,
    `− ${formatEmailMoney(data.discountAmount, locale)}`,
  ));
  if (money(data.serviceChargeAmount ?? 0).gt(0)) costRows.push(row(copy.serviceCharge, formatEmailMoney(data.serviceChargeAmount, locale)));
  if (money(data.taxAmount ?? 0).gt(0)) costRows.push(row(copy.vat, formatEmailMoney(data.taxAmount, locale)));
  costRows.push(row(copy.total, formatEmailMoney(data.totalAmount, locale)));
  const paymentRows = [];
  if (data.paymentMethod) paymentRows.push(row(copy.method, PAYMENT_METHOD[locale][data.paymentMethod] ?? data.paymentMethod));
  if (data.paymentStatus) paymentRows.push(row(copy.paymentStatus, PAYMENT_STATUS[locale][data.paymentStatus] ?? data.paymentStatus));
  paymentRows.push(row(copy.paid, formatEmailMoney(data.amountPaid, locale)));
  paymentRows.push(row(copy.bookingStatus, BOOKING_STATUS[locale][data.bookingStatus] ?? data.bookingStatus));

  const image = data.roomImageUrl
    ? `<img src="${escapeHtml(data.roomImageUrl)}" alt="${escapeHtml(data.roomImageAlt)}" style="display:block;width:100%;height:auto">`
    : "";
  const cta = data.bookingDetailUrl
    ? `<p style="text-align:center"><a href="${escapeHtml(data.bookingDetailUrl)}">${escapeHtml(copy.cta)}</a></p>`
    : "";
  const html = `<!doctype html><html lang="${copy.lang}"><body style="margin:0;background:#F7F5F0;font-family:Arial,sans-serif;color:#163B47"><main style="max-width:640px;margin:auto;background:#FFFDFC"><header style="padding:28px;text-align:center"><strong style="font-size:28px;color:#2E90FA">Diamond Sea</strong><h1>${escapeHtml(copy.title)}</h1><p>${escapeHtml(copy.intro)}</p><p>${escapeHtml(copy.code)}: <strong>${escapeHtml(data.bookingCode)}</strong></p></header>${image}${section(copy.room, [row(copy.room, data.roomTypeName), ...(data.roomName ? [row(locale === "EN" ? "Room" : "Phòng", data.roomName)] : [])])}${section(copy.stay, [row(copy.checkIn, formatDate(data.checkIn, locale)), row(copy.checkOut, formatDate(data.checkOut, locale)), row(copy.nights, data.numberOfNights)])}${section(copy.guest, [row(copy.name, data.guestName), row(copy.email, data.recipientEmail), ...(data.guestPhone ? [row(copy.phone, data.guestPhone)] : [])])}${serviceRows.length ? section(copy.services, serviceRows) : ""}${section(copy.costs, costRows)}${section(copy.payment, paymentRows)}${cta}<footer style="padding:24px;text-align:center;background:#0D2936;color:#fff">${escapeHtml(copy.footer)}</footer></main></body></html>`;
  return {
    subject: copy.subject.replace("{code}", data.bookingCode),
    html,
  };
}

export async function sendBookingConfirmationEmail(
  bookingId,
  {
    client = prisma,
    transport = mailer,
    log = logger,
    origin = process.env.FE_ORIGIN,
    from = `"Diamond Sea" <${process.env.SMTP_USER}>`,
  } = {},
) {
  try {
    const data = await loadBookingConfirmationEmailData(client, bookingId, { origin });
    if (!data.recipientEmail) {
      log.warn({ bookingId: data.bookingId, outcome: "SKIPPED_NO_RECIPIENT" }, "Booking confirmation email skipped");
      return { outcome: "SKIPPED_NO_RECIPIENT", bookingId: data.bookingId };
    }
    const rendered = renderBookingConfirmationEmail(data);
    await transport.sendMail({ from, to: data.recipientEmail, subject: rendered.subject, html: rendered.html });
    log.info({ bookingId: data.bookingId, outcome: "SENT" }, "Booking confirmation email sent");
    return { outcome: "SENT", bookingId: data.bookingId };
  } catch (error) {
    const id = Number(bookingId);
    log.error({
      bookingId: Number.isSafeInteger(id) && id > 0 ? id : undefined,
      outcome: "FAILED",
      errorType: error?.name,
      errorCode: error?.code,
    }, "Booking confirmation email failed");
    return { outcome: "FAILED", bookingId: Number.isSafeInteger(id) && id > 0 ? id : undefined };
  }
}
