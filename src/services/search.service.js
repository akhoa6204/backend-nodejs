import { prisma } from "../config/prisma.js";
import { permissionsForRole } from "../constants/permissions.js";
import { AppError } from "../utils/app-error.js";
import { emailKeyOf, phoneKeyOf } from "../validators/guest.validator.js";

const LIMIT = 6;
const tagsOf = (profile) => (Array.isArray(profile?.tags) ? profile.tags : []);

export function parseSearchQuery(query = {}) {
  const q = typeof query.q === "string" ? query.q.trim() : "";
  if (q.length < 2) throw new AppError("INVALID_QUERY", "Nhập ít nhất 2 ký tự để tìm kiếm", 400);
  if (q.length > 100) throw new AppError("INVALID_QUERY", "Từ khoá tối đa 100 ký tự", 400);
  return { q };
}

/** Guest profiles keyed by phone key and email, for tagging bookings (VIP, blacklist). */
async function profilesFor(client, bookings) {
  const phoneKeys = [...new Set(bookings.map((b) => phoneKeyOf(b.phone)).filter(Boolean))];
  const emails = [...new Set(bookings.map((b) => emailKeyOf(b.email)).filter(Boolean))];
  if (!phoneKeys.length && !emails.length) return () => null;
  const profiles = await client.guestProfile.findMany({
    where: { OR: [...(phoneKeys.length ? [{ phoneKey: { in: phoneKeys } }] : []), ...(emails.length ? [{ email: { in: emails } }] : [])] },
    select: { id: true, fullName: true, phoneKey: true, email: true, tags: true, note: true },
  });
  return (booking) => {
    const phoneKey = phoneKeyOf(booking.phone);
    const email = emailKeyOf(booking.email);
    return profiles.find((p) => phoneKey && p.phoneKey === phoneKey)
      ?? profiles.find((p) => email && emailKeyOf(p.email) === email)
      ?? null;
  };
}

const presentProfileSummary = (profile) => profile && ({
  id: profile.id,
  tags: tagsOf(profile),
  vip: tagsOf(profile).includes("VIP"),
  blacklisted: tagsOf(profile).includes("BLACKLIST"),
  note: profile.note ?? null,
});

/**
 * One search box across bookings, guests, rooms and invoices. Each section is
 * included only when the caller's role can read it.
 */
export async function globalSearch({ q }, { role, client = prisma } = {}) {
  const can = new Set(permissionsForRole(role));
  const digits = q.replace(/\D/g, "");
  const result = { bookings: [], guests: [], rooms: [], invoices: [] };

  const tasks = [];
  if (can.has("BOOKING_READ")) tasks.push((async () => {
    const rows = await client.booking.findMany({
      where: { OR: [
        { bookingCode: { contains: q } },
        { fullName: { contains: q } },
        { email: { contains: q } },
        ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
      ] },
      select: {
        id: true, bookingCode: true, fullName: true, phone: true, email: true, status: true, checkIn: true, checkOut: true,
        room: { select: { id: true, name: true, roomType: { select: { name: true } } } },
      },
      orderBy: { checkIn: "desc" },
      take: LIMIT,
    });
    const profileOf = await profilesFor(client, rows);
    result.bookings = rows.map((row) => ({
      id: row.id,
      bookingCode: row.bookingCode,
      guestName: row.fullName,
      phone: row.phone,
      status: row.status,
      checkIn: row.checkIn,
      checkOut: row.checkOut,
      room: row.room ? { id: row.room.id, name: row.room.name, roomType: row.room.roomType?.name ?? null } : null,
      guest: presentProfileSummary(profileOf(row)),
    }));
  })());
  if (can.has("GUEST_READ")) tasks.push((async () => {
    const rows = await client.guestProfile.findMany({
      where: { OR: [
        { fullName: { contains: q } },
        { email: { contains: q } },
        ...(digits.length >= 3 ? [{ phoneKey: { contains: digits } }] : []),
        { idNumber: { contains: q } },
      ] },
      select: { id: true, fullName: true, phone: true, email: true, tags: true, note: true },
      orderBy: { updatedAt: "desc" },
      take: LIMIT,
    });
    result.guests = rows.map((row) => ({ id: row.id, fullName: row.fullName, phone: row.phone, email: row.email, ...presentProfileSummary(row) }));
  })());
  if (can.has("ROOM_READ")) tasks.push((async () => {
    const rows = await client.room.findMany({
      where: { isActive: true, OR: [{ name: { contains: q } }, { roomType: { is: { name: { contains: q } } } }] },
      select: { id: true, name: true, floor: true, status: true, roomType: { select: { name: true } } },
      orderBy: [{ floor: "asc" }, { name: "asc" }],
      take: LIMIT,
    });
    result.rooms = rows.map((row) => ({ id: row.id, name: row.name, floor: row.floor ?? null, status: row.status, roomType: row.roomType?.name ?? null }));
  })());
  if (can.has("INVOICE_READ")) tasks.push((async () => {
    const rows = await client.invoice.findMany({
      where: { invoiceCode: { contains: q } },
      select: { id: true, invoiceCode: true, status: true, bookingId: true, booking: { select: { bookingCode: true, fullName: true } } },
      orderBy: { id: "desc" },
      take: LIMIT,
    });
    result.invoices = rows.map((row) => ({
      id: row.id, invoiceCode: row.invoiceCode, status: row.status, bookingId: row.bookingId,
      bookingCode: row.booking?.bookingCode ?? null, guestName: row.booking?.fullName ?? null,
    }));
  })());
  await Promise.all(tasks);
  return result;
}

/** Guest profile behind a booking (matched by phone, then email): VIP flag and front-desk note. */
export async function getBookingGuestProfile(bookingIdValue, { client = prisma } = {}) {
  const bookingId = Number(bookingIdValue);
  if (!Number.isSafeInteger(bookingId) || bookingId <= 0) throw new AppError("INVALID_ID", "Booking id must be a positive integer", 400);
  const booking = await client.booking.findUnique({ where: { id: bookingId }, select: { id: true, phone: true, email: true } });
  if (!booking) throw new AppError("BOOKING_NOT_FOUND", "Booking not found", 404);
  const profileOf = await profilesFor(client, [booking]);
  return presentProfileSummary(profileOf(booking));
}
