import { prisma } from "../config/prisma.js";
import { mailFrontendOrigin } from "../integrations/mail/mail.client.js";
import { renderGuestTemplateEmail, sendGuestTemplateEmail } from "../integrations/mail/guest-template-email.js";
import { AppError } from "../utils/app-error.js";
import baseLogger from "../utils/logger.js";
import { getSettingGroup } from "./setting.service.js";

const logger = baseLogger.child({ module: "GuestEmail" });
const HOTEL_TIME_ZONE = "Asia/Ho_Chi_Minh";
const DAY_MS = 86_400_000;

export const GUEST_EMAIL_TEMPLATES = Object.freeze({
  ARRIVAL_REMINDER: "arrivalReminder",
  CANCELLATION: "cancellation",
  REVIEW_INVITE: "reviewInvite",
});

const BOOKING_SELECT = Object.freeze({
  id: true, bookingCode: true, fullName: true, email: true, checkIn: true, checkOut: true, status: true,
  customer: { select: { user: { select: { email: true, fullName: true } } } },
  room: { select: { name: true, roomType: { select: { name: true } } } },
  cancelReason: { select: { content: true } },
});

const dmy = (value) => {
  const [y, m, d] = new Date(value).toISOString().slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
};

/** Hotel calendar date (YYYY-MM-DD) of an instant. */
export function hotelDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: HOTEL_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const dateOnly = (ymd) => new Date(`${ymd}T00:00:00.000Z`);
const addDays = (ymd, days) => new Date(dateOnly(ymd).getTime() + days * DAY_MS);

export function bookingEmailVariables(booking, { hotel, policy, origin = mailFrontendOrigin } = {}) {
  const base = String(origin ?? "").replace(/\/$/, "");
  return {
    guestName: booking.fullName || booking.customer?.user?.fullName || "Quý khách",
    bookingCode: booking.bookingCode,
    hotelName: hotel?.name ?? "",
    hotelPhone: hotel?.phone ?? "",
    roomType: booking.room?.roomType?.name ?? "",
    checkIn: dmy(booking.checkIn),
    checkOut: dmy(booking.checkOut),
    checkInTime: policy?.checkInTime ?? "14:00",
    bookingLink: base ? `${base}/account/bookings/${booking.id}` : "",
    reviewLink: base ? `${base}/account/bookings/${booking.id}?review=1` : "",
    cancelReason: booking.cancelReason?.content ?? "",
  };
}

const recipientOf = (booking) => booking.email || booking.customer?.user?.email || null;

/**
 * Sends one automatic email for a booking, at most once per type. Returns
 * SENT, DISABLED, NO_EMAIL or ALREADY_SENT. The log row is written first so two
 * sweeps never send twice; it is removed again if sending fails.
 */
export async function sendBookingEmail(type, bookingId, { client = prisma, transport, origin } = {}) {
  const key = GUEST_EMAIL_TEMPLATES[type];
  if (!key) throw new Error(`Unknown guest email type ${type}`);
  const [templates, hotel, policy] = await Promise.all([
    getSettingGroup("emailTemplates", client), getSettingGroup("hotel", client), getSettingGroup("bookingPolicy", client),
  ]);
  const template = templates[key];
  if (!template?.enabled) return { outcome: "DISABLED" };
  const booking = await client.booking.findUnique({ where: { id: bookingId }, select: BOOKING_SELECT });
  const to = booking && recipientOf(booking);
  if (!to) return { outcome: "NO_EMAIL" };
  try {
    await client.guestEmailLog.create({ data: { bookingId, type, to } });
  } catch (error) {
    if (error?.code === "P2002") return { outcome: "ALREADY_SENT" };
    throw error;
  }
  try {
    await sendGuestTemplateEmail({
      to, template, variables: bookingEmailVariables(booking, { hotel, policy, origin }),
      ...(transport ? { transport } : {}),
    });
  } catch (error) {
    await client.guestEmailLog.deleteMany({ where: { bookingId, type } }).catch(() => undefined);
    throw error;
  }
  return { outcome: "SENT", to };
}

/** Fire-and-forget after a commit; failures are only logged. */
export function dispatchBookingEmail(type, bookingId, options = {}) {
  return sendBookingEmail(type, bookingId, options).catch((error) => {
    (options.log ?? logger).error({ err: error, bookingId, type }, "Guest email failed");
    return { outcome: "FAILED" };
  });
}

/** Bookings that should get the arrival reminder or review invite today. */
export async function findDueBookingIds(type, { client = prisma, now = new Date() } = {}) {
  const templates = await getSettingGroup("emailTemplates", client);
  const today = hotelDate(now);
  if (type === "ARRIVAL_REMINDER") {
    const { enabled, daysBefore } = templates.arrivalReminder;
    if (!enabled) return [];
    const rows = await client.booking.findMany({
      where: {
        status: "CONFIRMED",
        checkIn: { gt: dateOnly(today), lte: addDays(today, daysBefore) },
        NOT: { guestEmailLogs: { some: { type } } },
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }
  if (type === "REVIEW_INVITE") {
    const { enabled, daysAfter } = templates.reviewInvite;
    if (!enabled) return [];
    const rows = await client.booking.findMany({
      where: {
        status: "CHECKED_OUT",
        checkOut: { lte: addDays(today, -daysAfter), gte: addDays(today, -(daysAfter + 7)) },
        review: { is: null },
        customerId: { not: null },
        NOT: { guestEmailLogs: { some: { type } } },
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }
  return [];
}

export async function runGuestEmailSweep({ client = prisma, now = new Date(), transport, log = logger } = {}) {
  const summary = { ARRIVAL_REMINDER: 0, REVIEW_INVITE: 0, failed: 0 };
  for (const type of ["ARRIVAL_REMINDER", "REVIEW_INVITE"]) {
    for (const bookingId of await findDueBookingIds(type, { client, now })) {
      try {
        const result = await sendBookingEmail(type, bookingId, { client, transport });
        if (result.outcome === "SENT") summary[type] += 1;
      } catch (error) {
        summary.failed += 1;
        log.error({ err: error, bookingId, type }, "Guest email failed");
      }
    }
  }
  return summary;
}

const SAMPLE_BOOKING = Object.freeze({
  id: 1, bookingCode: "DS-250001", fullName: "Nguyễn Văn An",
  checkIn: new Date("2027-01-20T00:00:00Z"), checkOut: new Date("2027-01-22T00:00:00Z"),
  room: { name: "301", roomType: { name: "Deluxe Ocean View" } },
  cancelReason: { content: "Thay đổi lịch trình" },
});

/** Renders a template (saved or the draft in the body) with sample data for the editor preview. */
export async function previewGuestEmail(body = {}, { client = prisma } = {}) {
  const key = GUEST_EMAIL_TEMPLATES[body.type];
  if (!key) throw new AppError("INVALID_EMAIL_TYPE", "type must be ARRIVAL_REMINDER, CANCELLATION or REVIEW_INVITE", 400);
  const [templates, hotel, policy] = await Promise.all([
    getSettingGroup("emailTemplates", client), getSettingGroup("hotel", client), getSettingGroup("bookingPolicy", client),
  ]);
  const template = {
    subject: typeof body.subject === "string" && body.subject.trim() ? body.subject : templates[key].subject,
    body: typeof body.body === "string" && body.body.trim() ? body.body : templates[key].body,
  };
  if (template.subject.length > 200 || template.body.length > 5000)
    throw new AppError("INVALID_TEMPLATE", "Tiêu đề tối đa 200 ký tự, nội dung tối đa 5000 ký tự", 400);
  return renderGuestTemplateEmail(template, bookingEmailVariables(SAMPLE_BOOKING, { hotel, policy }));
}
