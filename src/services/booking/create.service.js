import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  calculateStayNights,
  buildTaxRatesSnapshot,
  createBookingInvoice,
  toMoney,
} from "../invoice.service.js";
import { getSettingGroup } from "../setting.service.js";
import { resolvePromotionForBooking } from "../promotion.service.js";
import { quoteStay } from "../pricing.service.js";
import { normalizeRole } from "../../constants/permissions.js";
import { BLOCKING_BOOKING_STATUSES } from "../../constants/booking.constants.js";
import { presentBooking, presentCreatedBooking } from "../../presenters/booking.presenter.js";
import { BookingDomainError } from "../../validators/booking.validator.js";
import { checkInBookingInTransaction } from "./stay.service.js";
import { confirmBookingInTransaction } from "./confirm.service.js";
import { recalculateInvoice } from "../invoice.service.js";

export const BOOKING_SOURCES = Object.freeze(["WEBSITE", "PHONE", "EMAIL", "WALK_IN", "OTHER"]);
export const WALK_IN_PAYMENT_METHODS = Object.freeze(["CASH", "CARD", "TRANSFER"]);
const MAX_EXTRA_BEDS = 2;

function boundedInteger(value, field, { min, max, fallback }) {
  if (value == null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max)
    throw new BookingDomainError("INVALID_GUEST_COUNT", `${field} must be an integer from ${min} to ${max}`);
  return number;
}

/** Adults, children (with ages) and extra beds; children under `freeUnderAge` do not use a bed. */
export function parseGuestCounts(body = {}) {
  const adults = boundedInteger(body.adults, "adults", { min: 1, max: 10, fallback: 1 });
  const children = boundedInteger(body.children, "children", { min: 0, max: 10, fallback: 0 });
  let childAges = null;
  if (body.childAges != null) {
    if (!Array.isArray(body.childAges) || body.childAges.length !== children)
      throw new BookingDomainError("INVALID_CHILD_AGES", "childAges must list one age per child");
    childAges = body.childAges.map((age) => boundedInteger(age, "childAges", { min: 0, max: 17, fallback: 0 }));
  }
  const extraBeds = boundedInteger(body.extraBeds, "extraBeds", { min: 0, max: MAX_EXTRA_BEDS, fallback: 0 });
  return { adults, children, childAges, extraBeds };
}

/** Guests who need a bed: adults plus children at or above the free age (all children when ages are unknown). */
export function assertRoomCapacity({ adults, children, childAges, extraBeds }, capacity, freeUnderAge = 6) {
  const payingChildren = childAges ? childAges.filter((age) => age >= freeUnderAge).length : children;
  if (adults + payingChildren > Number(capacity) + extraBeds)
    throw new BookingDomainError("ROOM_CAPACITY_EXCEEDED", `Phòng chỉ đủ cho ${capacity} khách${extraBeds ? ` và ${extraBeds} giường phụ` : ""}`);
}
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^[0-9]{10}$/;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?$/;

function requiredString(value, field) {
  if (typeof value !== "string" || !value.trim())
    throw new BookingDomainError("REQUIRED_FIELD", `${field} is required`);
  return value.trim();
}

function optionalString(value) {
  if (value == null || value === "") return null;
  return String(value).trim() || null;
}

function normalizeLocalTime(value) {
  if (value == null) return null;
  const normalized = String(value).trim();
  return /^\d{2}:\d{2}$/.test(normalized) ? `${normalized}:00` : normalized;
}

function positiveId(value, field) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new BookingDomainError("INVALID_ID", `${field} must be a positive integer`);
  return id;
}

function optionalId(value, field) {
  return value == null || value === "" ? null : positiveId(value, field);
}

function parseCalendarDate(value, field) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BookingDomainError("INVALID_BOOKING_DATE", `${field} must be a calendar date`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new BookingDomainError("INVALID_BOOKING_DATE", `${field} must be a valid calendar date`);
  return date;
}

export function generateBookingCode({ now = Date.now(), entropy } = {}) {
  const timestamp = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0)
    throw new BookingDomainError("INVALID_BOOKING_CODE_TIME", "Booking code time is invalid");
  const suffix = String(entropy ?? randomBytes(6).toString("hex"))
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 12);
  if (!suffix)
    throw new BookingDomainError("INVALID_BOOKING_CODE_ENTROPY", "Booking code entropy is invalid");
  return `BOOK_${timestamp}_${suffix.toUpperCase()}`;
}

export function mapBookingCreateRequest(body = {}) {
  const roomId = positiveId(body.roomId, "roomId");
  const checkInDate = requiredString(body.checkInDate, "checkInDate");
  const checkOutDate = requiredString(body.checkOutDate, "checkOutDate");
  const checkIn = parseCalendarDate(checkInDate, "checkInDate");
  const checkOut = parseCalendarDate(checkOutDate, "checkOutDate");
  const nights = calculateStayNights(checkInDate, checkOutDate);
  const guestName = requiredString(body.guestName, "guestName");
  const guestPhone = requiredString(body.guestPhone, "guestPhone");
  if (!PHONE_PATTERN.test(guestPhone))
    throw new BookingDomainError("PHONE_INVALID", "guestPhone must contain exactly 10 digits");
  const guestEmail = optionalString(body.guestEmail);
  if (guestEmail && !EMAIL_PATTERN.test(guestEmail))
    throw new BookingDomainError("EMAIL_INVALID", "guestEmail must be a valid email address");
  const estimatedArrivalTime = normalizeLocalTime(optionalString(body.estimatedArrivalTime));
  if (estimatedArrivalTime && !TIME_PATTERN.test(estimatedArrivalTime))
    throw new BookingDomainError(
      "INVALID_ARRIVAL_TIME",
      "estimatedArrivalTime must be a valid local time",
    );
  if (body.bookingForSomeoneElse != null && typeof body.bookingForSomeoneElse !== "boolean")
    throw new BookingDomainError(
      "INVALID_GUEST_TYPE",
      "bookingForSomeoneElse must be a boolean",
    );
  const locale = body.locale == null || body.locale === "" ? "VI" : body.locale;
  if (!["VI", "EN"].includes(locale))
    throw new BookingDomainError("INVALID_LOCALE", "locale must be VI or EN");
  const source = body.source == null || body.source === "" ? null : String(body.source);
  if (source && !BOOKING_SOURCES.includes(source))
    throw new BookingDomainError("INVALID_SOURCE", `source must be one of ${BOOKING_SOURCES.join(", ")}`);
  if (body.walkIn != null && typeof body.walkIn !== "boolean")
    throw new BookingDomainError("INVALID_WALK_IN", "walkIn must be a boolean");
  const walkInPaymentMethod = body.paymentMethod == null || body.paymentMethod === "" ? "CASH" : String(body.paymentMethod);
  if (body.walkIn === true && !WALK_IN_PAYMENT_METHODS.includes(walkInPaymentMethod))
    throw new BookingDomainError("INVALID_PAYMENT_METHOD", `paymentMethod must be one of ${WALK_IN_PAYMENT_METHODS.join(", ")}`);
  return {
    ...parseGuestCounts(body),
    source,
    walkIn: body.walkIn === true,
    walkInPaymentMethod,
    roomId,
    customerId: optionalId(body.customerId, "customerId"),
    staffId: optionalId(body.staffId, "staffId"),
    checkInDate,
    checkOutDate,
    checkIn,
    checkOut,
    nights,
    estimatedArrivalTime,
    bookingForSomeoneElse: body.bookingForSomeoneElse === true,
    guestName,
    guestPhone,
    guestEmail,
    promotionCode: optionalString(body.promotionCode),
    locale,
  };
}

async function resolveTrustedIdentity(tx, input, actor, audience) {
  const actorId = actor?.id == null ? null : positiveId(actor.id, "authenticated user id");
  if (audience === "CUSTOMER") {
    if (input.staffId != null)
      throw new BookingDomainError("STAFF_ID_FORBIDDEN", "staffId cannot be assigned on customer creation", 403);
    if (!actorId) {
      if (input.customerId != null)
        throw new BookingDomainError("CUSTOMER_ID_FORBIDDEN", "Anonymous callers cannot assign customerId", 403);
      return { customer: null, staff: null };
    }
    if (normalizeRole(actor.roleName || actor.role) !== "USER")
      throw new BookingDomainError("CUSTOMER_ID_FORBIDDEN", "Customer creation requires a customer identity", 403);
    if (input.customerId != null && input.customerId !== actorId)
      throw new BookingDomainError("CUSTOMER_ID_FORBIDDEN", "customerId must match the authenticated customer", 403);
    const customer = await tx.customer.findUnique({
      where: { userId: actorId },
      include: { user: true },
    });
    if (!customer) throw new BookingDomainError("CUSTOMER_NOT_FOUND", "Customer not found", 404);
    return { customer, staff: null };
  }
  if (!actorId) throw new BookingDomainError("UNAUTHENTICATED", "Unauthenticated", 401);
  if (input.staffId != null && input.staffId !== actorId)
    throw new BookingDomainError("STAFF_ID_FORBIDDEN", "staffId must match the authenticated staff member", 403);
  const staff = await tx.staff.findUnique({
    where: { userId: actorId },
    include: { user: true },
  });
  if (!staff) throw new BookingDomainError("STAFF_NOT_FOUND", "Staff not found", 404);
  const customer = input.customerId == null
    ? null
    : await tx.customer.findUnique({
        where: { userId: input.customerId },
        include: { user: true },
      });
  if (input.customerId != null && !customer)
    throw new BookingDomainError("CUSTOMER_NOT_FOUND", "Customer not found", 404);
  return { customer, staff };
}

export async function lockRoomForBooking(tx, roomId) {
  if (!tx?.$queryRaw || !tx?.room?.findUnique)
    throw new BookingDomainError("INVALID_TRANSACTION_CLIENT", "Transaction client cannot lock Room");
  const lockedRows = await tx.$queryRaw(
    Prisma.sql`SELECT id FROM \`Room\` WHERE id = ${roomId} FOR UPDATE`,
  );
  if (!Array.isArray(lockedRows) || lockedRows.length === 0)
    throw new BookingDomainError("ROOM_NOT_FOUND", "Room not found", 404);
  const room = await tx.room.findUnique({
    where: { id: roomId },
    include: {
      roomType: {
        include: {
          amenities: { include: { amenity: true } },
          images: { orderBy: [{ isPrimary: "desc" }, { id: "asc" }] },
        },
      },
    },
  });
  if (!room) throw new BookingDomainError("ROOM_NOT_FOUND", "Room not found", 404);
  if (!room.isActive) throw new BookingDomainError("ROOM_INACTIVE", "Room is inactive");
  if (!room.roomType)
    throw new BookingDomainError("ROOM_TYPE_NOT_FOUND", "Room type not found", 404);
  if (!room.roomType.isActive)
    throw new BookingDomainError("ROOM_TYPE_INACTIVE", "Room type is inactive");
  if (room.status !== "VACANT_CLEAN")
    throw new BookingDomainError("ROOM_NOT_VACANT_CLEAN", "Room is not available for booking", 409);
  return room;
}

export async function assertNoBookingOverlap(tx, { roomId, checkIn, checkOut }) {
  const overlapping = await tx.booking.findFirst({
    where: {
      roomId,
      status: { in: [...BLOCKING_BOOKING_STATUSES] },
      checkIn: { lt: checkOut },
      checkOut: { gt: checkIn },
    },
    select: { id: true },
  });
  if (overlapping)
    throw new BookingDomainError(
      "BOOKING_ALREADY_EXISTS",
      "Room is unavailable for the selected dates",
      409,
    );
}

export async function reservePromotionQuota(tx, pricing = {}) {
  if (!tx?.$executeRaw)
    throw new BookingDomainError(
      "INVALID_TRANSACTION_CLIENT",
      "Transaction client cannot reserve Promotion quota",
    );
  const uniquePromotions = new Map();
  for (const promotion of [pricing.manualPromotion, pricing.autoPromotion]) {
    if (!promotion) continue;
    const id = positiveId(promotion.id, "promotion.id");
    if (
      !promotion.name
      || !promotion.discountType
      || promotion.discountValue == null
      || !Number.isInteger(Number(promotion.quotaTotal))
    ) throw new BookingDomainError("INVALID_PROMOTION", "Applied promotion is incomplete");
    uniquePromotions.set(id, promotion);
  }
  for (const [id, promotion] of [...uniquePromotions].sort(([a], [b]) => a - b)) {
    const quotaTotal = Number(promotion.quotaTotal);
    if (quotaTotal <= 0) continue;
    const affectedRows = await tx.$executeRaw(
      Prisma.sql`
        UPDATE \`Promotion\`
        SET \`quota_used\` = \`quota_used\` + 1
        WHERE id = ${id}
          AND \`is_active\` = true
          AND \`quota_total\` > 0
          AND \`quota_used\` < \`quota_total\`
      `,
    );
    if (affectedRows !== 1)
      throw new BookingDomainError(
        "PROMOTION_QUOTA_EXHAUSTED",
        "Promotion quota is exhausted",
        409,
      );
  }
  return [...uniquePromotions.keys()];
}

function isUniqueConstraintError(error) {
  return error?.code === "P2002";
}

export async function createAtomicBooking(
  client,
  {
    body,
    actor = null,
    audience = "CUSTOMER",
    now = new Date(),
    bookingCode = generateBookingCode({ now }),
    invoiceCode,
  },
) {
  if (!client?.$transaction)
    throw new BookingDomainError("INVALID_PRISMA_CLIENT", "Prisma client is required");
  const input = mapBookingCreateRequest(body);
  if (input.walkIn) {
    if (audience === "CUSTOMER")
      throw new BookingDomainError("WALK_IN_FORBIDDEN", "Only the front desk can create walk-in bookings", 403);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(now);
    if (input.checkInDate !== today)
      throw new BookingDomainError("WALK_IN_DATE", "Khách vãng lai phải nhận phòng trong hôm nay");
  }
  return client.$transaction(async (tx) => {
    const room = await lockRoomForBooking(tx, input.roomId);
    const bookingPolicy = await getSettingGroup("bookingPolicy", tx);
    assertRoomCapacity(input, room.roomType.capacity, bookingPolicy.children?.freeUnderAge);
    await assertNoBookingOverlap(tx, input);
    const { customer, staff } = await resolveTrustedIdentity(tx, input, actor, audience);
    // Nightly rates (hand-set prices, weekend/season rules) and stay rules
    // give one even per-night price so the ROOM line stays unit x nights.
    const stayQuote = await quoteStay(tx, {
      roomType: room.roomType,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      channel: audience === "CUSTOMER" ? "WEBSITE" : "FRONT_DESK",
      bookedAt: now,
    });
    const nightlyUnitPrice = toMoney(stayQuote.unitPrice, "pricing.unitPrice");
    const subtotal = nightlyUnitPrice
      .times(input.nights)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const resolvedPricing = await resolvePromotionForBooking({
      totalBefore: Number(subtotal),
      promoCode: input.promotionCode,
      now,
      client: tx,
      stay: { roomTypeId: room.roomType.id, nights: input.nights, checkIn: input.checkIn, bookedAt: now },
    });
    if (resolvedPricing.reason)
      throw new BookingDomainError("INVALID_PROMOTION", resolvedPricing.reason);
    const promotionDiscount = toMoney(resolvedPricing.promotionDiscount, "pricing.promotionDiscount");
    const autoDiscount = toMoney(resolvedPricing.autoDiscount, "pricing.autoDiscount");
    const totalDiscount = Prisma.Decimal.min(
      subtotal,
      promotionDiscount.plus(autoDiscount),
    ).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const pricing = {
      ...resolvedPricing,
      nights: input.nights,
      basePrice: toMoney(room.roomType.basePrice),
      nightlyUnitPrice,
      stayRules: stayQuote.stayRules,
      subtotal,
      promotionDiscount,
      autoDiscount,
      totalDiscount,
      discountAmount: totalDiscount,
      finalTotal: subtotal.minus(totalDiscount).toDecimalPlaces(2),
    };
    await reservePromotionQuota(tx, pricing);
    let booking;
    try {
      booking = await tx.booking.create({
        data: {
          bookingCode,
          roomId: room.id,
          ...(customer ? { customerId: customer.id } : {}),
          ...(staff ? { staffId: staff.id } : {}),
          checkIn: input.checkIn,
          checkOut: input.checkOut,
          arrivalTime: input.estimatedArrivalTime,
          guestType: input.bookingForSomeoneElse ? "OTHER" : "SELF",
          fullName: input.guestName,
          phone: input.guestPhone,
          email: input.guestEmail,
          emailLocale: input.locale,
          refundable: false,
          status: "PENDING",
          adults: input.adults,
          children: input.children,
          ...(input.childAges ? { childAges: input.childAges } : {}),
          extraBeds: input.extraBeds,
          source: input.walkIn ? "WALK_IN" : input.source ?? (audience === "CUSTOMER" ? "WEBSITE" : "PHONE"),
        },
      });
    } catch (error) {
      if (isUniqueConstraintError(error))
        throw new BookingDomainError(
          "BOOKING_CODE_CONFLICT",
          "Booking code already exists",
          409,
          error,
        );
      throw error;
    }
    const invoiceResult = await createBookingInvoice(tx, {
      bookingId: booking.id,
      nights: input.nights,
      roomBasePrice: nightlyUnitPrice,
      pricing,
      taxRates: buildTaxRatesSnapshot(await getSettingGroup("taxFee", tx)),
      issuedAt: now,
      ...(invoiceCode == null ? {} : { invoiceCode }),
      roomDescription: `Room ${room.name ?? room.id} (${input.nights} night${input.nights === 1 ? "" : "s"})`,
    });
    const extraItems = [];
    const extraBedPrice = toMoney(bookingPolicy.extraBedPrice ?? 0);
    if (input.extraBeds > 0 && extraBedPrice.greaterThan(0)) {
      extraItems.push(await tx.invoiceItem.create({
        data: {
          invoiceId: invoiceResult.invoice.id,
          type: "FEE",
          description: `Giường phụ (${input.extraBeds} giường)`,
          quantity: input.extraBeds * input.nights,
          unitPrice: extraBedPrice,
          totalPrice: extraBedPrice.times(input.extraBeds * input.nights),
        },
      }));
      await recalculateInvoice(tx, invoiceResult.invoice.id);
    }
    for (const promotion of [pricing.manualPromotion, pricing.autoPromotion]) {
      if (promotion?.discountType !== "FREE_SERVICE" || !promotion.giftServiceId || !tx.service?.findUnique) continue;
      const gift = await tx.service.findUnique({ where: { id: Number(promotion.giftServiceId) } });
      if (!gift) continue;
      extraItems.push(await tx.invoiceItem.create({
        data: {
          invoiceId: invoiceResult.invoice.id,
          type: "SERVICE",
          description: `Tặng: ${gift.name}`,
          quantity: Math.max(1, Math.round(Number(promotion.discountValue) || 1)),
          unitPrice: 0,
          totalPrice: 0,
          serviceId: gift.id,
          promotionId: promotion.id,
        },
      }));
    }
    if (input.walkIn) return completeWalkIn(tx, { booking, invoiceId: invoiceResult.invoice.id, actorId: actor?.id, method: input.walkInPaymentMethod, now });
    return presentCreatedBooking({
      booking,
      invoice: {
        ...invoiceResult.invoice,
        items: [invoiceResult.roomItem, ...extraItems],
        payments: [],
        invoicePromotions: invoiceResult.promotionSnapshots,
      },
      room,
      customer,
      staff,
    });
  });
}

/**
 * Walk-in: the guest pays the whole stay at the desk and gets the room now,
 * so the booking is paid, confirmed and checked in in the same transaction.
 */
async function completeWalkIn(tx, { booking, invoiceId, actorId, method, now }) {
  const { payableAmount } = await recalculateInvoice(tx, invoiceId);
  await tx.payment.create({
    data: {
      invoiceId,
      type: "ROOM_PAYMENT",
      amount: payableAmount,
      method,
      status: "SUCCESS",
      paidAt: now,
      ...(actorId ? { createdByUserId: Number(actorId) } : {}),
    },
  });
  await recalculateInvoice(tx, invoiceId);
  await confirmBookingInTransaction(tx, booking.id);
  const checkedIn = await checkInBookingInTransaction(tx, booking.id);
  return presentBooking(checkedIn);
}

export function mapBookingCreationError(error) {
  if (error instanceof BookingDomainError)
    return { status: error.status, message: error.message };
  if (["BookingConfirmationError", "BookingCheckInError"].includes(error?.name))
    return { status: 400, message: error.message };
  if (error?.name === "InvoiceDomainError") {
    const status = ["INVOICE_CODE_CONFLICT"].includes(error.code) ? 409 : 400;
    return { status, message: error.message };
  }
  return { status: 500, message: "Internal server error" };
}
