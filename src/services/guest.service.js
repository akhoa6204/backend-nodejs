import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { buildOffsetMeta, parsePageLimitQuery } from "../utils/pagination.js";
import {
  emailKeyOf,
  parseGuestCreate,
  parseGuestId,
  parseGuestListQuery,
  parseGuestLookup,
  parseGuestUpdate,
  phoneKeyOf,
} from "../validators/guest.validator.js";

const DAY_MS = 86_400_000;
/** Bookings that never turned into a stay do not count toward a guest's history. */
const DROPPED = new Set(["CANCELLED", "NO_SHOW"]);
const STAYED = new Set(["CHECKED_IN", "CHECKED_OUT", "OVERDUE"]);
const IN_HOUSE = new Set(["CHECKED_IN", "OVERDUE"]);
const UPCOMING = new Set(["PENDING", "CONFIRMED"]);

const pageError = ({ field, reason, maxLimit }) => new AppError(
  "INVALID_PAGINATION",
  reason === "MAX_EXCEEDED" ? `${field} must not exceed ${maxLimit}` : `${field} must be a positive integer`,
  400,
);

const bookingSelect = {
  id: true,
  bookingCode: true,
  fullName: true,
  phone: true,
  email: true,
  status: true,
  checkIn: true,
  checkOut: true,
  createdAt: true,
  staffId: true,
  room: { select: { id: true, name: true, roomType: { select: { id: true, name: true } } } },
  invoice: { select: { subtotal: true, discountAmount: true, serviceCharge: true, tax: true } },
  review: { select: { overall: true, comment: true, createdAt: true, isActive: true } },
};

const money = (value) => Number(value ?? 0);
const nightsOf = (booking) => Math.max(1, Math.round((booking.checkOut - booking.checkIn) / DAY_MS));
const invoiceTotal = (invoice) => (invoice ? Math.max(0, money(invoice.subtotal) - money(invoice.discountAmount)) + money(invoice.serviceCharge) + money(invoice.tax) : 0);
const tagsOf = (profile) => (Array.isArray(profile.tags) ? profile.tags : []);
const startOfUtcDay = (now) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/**
 * Creates a profile for every phone (or email, when there is no phone) seen on
 * a booking that no profile covers yet, so walk-in and online guests both show
 * up. The profile's createdAt is the guest's first booking.
 */
export async function syncGuestProfiles(client = prisma, bookings = null) {
  const [rows, profiles] = await Promise.all([
    bookings ?? client.booking.findMany({ select: { fullName: true, phone: true, email: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    client.guestProfile.findMany({ select: { phoneKey: true, email: true } }),
  ]);
  const phones = new Set(profiles.map((p) => p.phoneKey).filter(Boolean));
  const emails = new Set(profiles.map((p) => emailKeyOf(p.email)).filter(Boolean));
  const fresh = new Map();
  for (const booking of [...rows].sort((a, b) => a.createdAt - b.createdAt)) {
    const phoneKey = phoneKeyOf(booking.phone);
    const email = emailKeyOf(booking.email);
    if ((phoneKey && phones.has(phoneKey)) || (email && emails.has(email))) continue;
    const key = phoneKey ? `p:${phoneKey}` : email ? `e:${email}` : null;
    if (!key) continue;
    const existing = fresh.get(key);
    if (existing) {
      // Keep the first booking's date and the newest name and contact details.
      existing.fullName = booking.fullName || existing.fullName;
      existing.phone = booking.phone || existing.phone;
      existing.email = email ?? existing.email;
      continue;
    }
    fresh.set(key, { fullName: booking.fullName || "-", phone: booking.phone || null, phoneKey, email, tags: [], createdAt: booking.createdAt });
  }
  if (fresh.size === 0) return 0;
  const created = await client.guestProfile.createMany({ data: [...fresh.values()], skipDuplicates: true });
  return created?.count ?? fresh.size;
}

function matcher(bookings) {
  const byPhone = new Map();
  const byEmail = new Map();
  for (const booking of bookings) {
    const phoneKey = phoneKeyOf(booking.phone);
    const email = emailKeyOf(booking.email);
    if (phoneKey) byPhone.set(phoneKey, [...(byPhone.get(phoneKey) ?? []), booking]);
    if (email) byEmail.set(email, [...(byEmail.get(email) ?? []), booking]);
  }
  return (profile) => {
    const found = new Map();
    for (const booking of byPhone.get(profile.phoneKey) ?? []) found.set(booking.id, booking);
    for (const booking of byEmail.get(emailKeyOf(profile.email)) ?? []) found.set(booking.id, booking);
    return [...found.values()].sort((a, b) => b.checkIn - a.checkIn || b.id - a.id);
  };
}

/** Stay counts, spend and "latest" for one guest, from the bookings matched to them. */
export function guestStats(bookings, now = new Date()) {
  const today = startOfUtcDay(now);
  const counted = bookings.filter((b) => !DROPPED.has(b.status));
  const stayed = counted.filter((b) => STAYED.has(b.status));
  const inHouse = counted.find((b) => IN_HOUSE.has(b.status)) ?? null;
  const arriving = counted
    .filter((b) => UPCOMING.has(b.status) && b.checkIn >= today)
    .sort((a, b) => a.checkIn - b.checkIn)[0] ?? null;
  const lastStay = stayed.filter((b) => b.status === "CHECKED_OUT").sort((a, b) => b.checkOut - a.checkOut)[0] ?? null;
  const reviews = bookings.map((b) => b.review).filter((r) => r && r.isActive !== false);
  const spend = stayed.reduce((sum, b) => sum + invoiceTotal(b.invoice), 0);
  let latest = { type: "NONE", date: null, room: null };
  if (inHouse) latest = { type: "IN_HOUSE", date: inHouse.checkIn, room: inHouse.room?.name ?? null };
  else if (arriving) latest = { type: "ARRIVING", date: arriving.checkIn, room: arriving.room?.name ?? null };
  else if (lastStay) latest = { type: "LAST_STAY", date: lastStay.checkOut, room: lastStay.room?.name ?? null };
  const firstStay = counted.length ? counted.reduce((min, b) => (b.checkIn < min ? b.checkIn : min), counted[0].checkIn) : null;
  return {
    stays: counted.length,
    nights: stayed.reduce((sum, b) => sum + nightsOf(b), 0),
    totalSpend: Math.round(spend),
    averageSpend: stayed.length ? Math.round(spend / stayed.length) : 0,
    firstStayAt: firstStay,
    lastStayAt: lastStay?.checkOut ?? null,
    inHouse: Boolean(inHouse),
    returning: counted.length >= 2,
    averageRating: reviews.length ? Math.round((reviews.reduce((s, r) => s + r.overall, 0) / reviews.length) * 10) / 10 : null,
    reviewCount: reviews.length,
    latest,
    lastActivityAt: counted[0]?.checkIn ?? null,
  };
}

function presentGuest(profile, stats) {
  return {
    id: profile.id,
    fullName: profile.fullName,
    phone: profile.phone,
    email: profile.email,
    idType: profile.idType ?? null,
    idNumber: profile.idNumber ?? null,
    dob: profile.dob ? profile.dob.toISOString().slice(0, 10) : null,
    nationality: profile.nationality ?? null,
    address: profile.address ?? null,
    tags: tagsOf(profile),
    note: profile.note ?? null,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    stats,
  };
}

const inSegment = (guest, segment) => {
  if (segment === "ALL") return true;
  if (segment === "IN_HOUSE") return guest.stats.inHouse;
  if (segment === "RETURNING") return guest.stats.returning;
  return guest.tags.includes(segment);
};

const matchesQuery = (profile, q) => {
  if (!q) return true;
  const needle = q.toLowerCase();
  const digits = q.replace(/\D/g, "");
  return profile.fullName.toLowerCase().includes(needle)
    || (profile.email ?? "").toLowerCase().includes(needle)
    || (digits.length >= 3 && (profile.phoneKey ?? "").includes(digits));
};

/** Every guest with their stats. Hotel-sized data, so this works in memory. */
async function loadGuests(client, now) {
  const bookings = await client.booking.findMany({ select: bookingSelect });
  await syncGuestProfiles(client, bookings);
  const profiles = await client.guestProfile.findMany({ orderBy: { id: "desc" } });
  const bookingsOf = matcher(bookings);
  return profiles.map((profile) => ({ profile, guest: presentGuest(profile, guestStats(bookingsOf(profile), now)), bookings: bookingsOf(profile) }));
}

const latestRank = { IN_HOUSE: 0, ARRIVING: 1, LAST_STAY: 2, NONE: 3 };
const byActivity = (a, b) => latestRank[a.stats.latest.type] - latestRank[b.stats.latest.type]
  || (b.stats.lastActivityAt ?? b.createdAt) - (a.stats.lastActivityAt ?? a.createdAt)
  || b.id - a.id;

export async function listGuests(query = {}, { client = prisma, now = new Date() } = {}) {
  const { page, limit, skip } = parsePageLimitQuery(query, { defaultLimit: 20, createError: pageError });
  const { segment, q } = parseGuestListQuery(query);
  const all = (await loadGuests(client, now))
    .filter(({ profile }) => matchesQuery(profile, q))
    .map(({ guest }) => guest)
    .filter((guest) => inSegment(guest, segment))
    .sort(byActivity);
  return { items: all.slice(skip, skip + limit), pagination: buildOffsetMeta({ page, limit, total: all.length }) };
}

export async function getGuestSummary({ client = prisma, now = new Date() } = {}) {
  const guests = (await loadGuests(client, now)).map(({ guest }) => guest);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const withStay = guests.filter((g) => g.stats.stays > 0);
  const returning = guests.filter((g) => g.stats.returning).length;
  const count = (segment) => guests.filter((g) => inSegment(g, segment)).length;
  return {
    total: guests.length,
    returningRate: withStay.length ? Math.round((returning / withStay.length) * 1000) / 10 : 0,
    newThisMonth: guests.filter((g) => g.createdAt >= monthStart).length,
    inHouse: count("IN_HOUSE"),
    segments: { ALL: guests.length, IN_HOUSE: count("IN_HOUSE"), RETURNING: returning, VIP: count("VIP"), CORPORATE: count("CORPORATE"), BLACKLIST: count("BLACKLIST") },
  };
}

function presentBooking(booking) {
  return {
    id: booking.id,
    bookingCode: booking.bookingCode,
    status: booking.status,
    checkInDate: booking.checkIn.toISOString().slice(0, 10),
    checkOutDate: booking.checkOut.toISOString().slice(0, 10),
    nights: nightsOf(booking),
    room: booking.room ? { id: booking.room.id, name: booking.room.name, roomType: booking.room.roomType?.name ?? null } : null,
    total: Math.round(invoiceTotal(booking.invoice)),
    source: booking.staffId ? "FRONT_DESK" : "WEBSITE",
  };
}

export async function getGuest(idValue, { client = prisma, now = new Date() } = {}) {
  const id = parseGuestId(idValue);
  const profile = await client.guestProfile.findUnique({ where: { id } });
  if (!profile) throw new AppError("GUEST_NOT_FOUND", "Guest not found", 404);
  // Stored phones vary in spacing and prefix, so match in memory like the list does.
  const bookings = matcher(await client.booking.findMany({ select: bookingSelect }))(profile);
  const sources = bookings.filter((b) => !DROPPED.has(b.status)).map((b) => (b.staffId ? "FRONT_DESK" : "WEBSITE"));
  const preferredSource = sources.length
    ? (sources.filter((s) => s === "WEBSITE").length >= sources.length / 2 ? "WEBSITE" : "FRONT_DESK")
    : null;
  return {
    ...presentGuest(profile, guestStats(bookings, now)),
    preferredSource,
    bookings: bookings.map(presentBooking),
    reviews: bookings
      .filter((b) => b.review && b.review.isActive !== false)
      .map((b) => ({ bookingCode: b.bookingCode, overall: b.review.overall, comment: b.review.comment ?? null, createdAt: b.review.createdAt })),
  };
}

async function findDuplicate(client, { phoneKey, email, excludeId = null }) {
  const or = [...(phoneKey ? [{ phoneKey }] : []), ...(email ? [{ email }] : [])];
  if (!or.length) return null;
  return client.guestProfile.findFirst({
    where: { OR: or, ...(excludeId ? { id: { not: excludeId } } : {}) },
    orderBy: { id: "asc" },
  });
}

async function describeDuplicate(client, profile, now) {
  const bookings = await client.booking.findMany({ select: bookingSelect });
  return { id: profile.id, fullName: profile.fullName, phone: profile.phone, email: profile.email, stays: guestStats(matcher(bookings)(profile), now).stays };
}

/** Used by the add-guest form to warn before saving a phone or email that already has a profile. */
export async function lookupGuest(query, { client = prisma, now = new Date() } = {}) {
  const { phoneKey, email, excludeId } = parseGuestLookup(query);
  const match = await findDuplicate(client, { phoneKey, email, excludeId });
  return { match: match ? await describeDuplicate(client, match, now) : null };
}

const duplicateError = (existing) => new AppError("GUEST_EXISTS", "A guest with this phone or email already exists", 409, { details: { existing } });

export async function createGuest(body, { client = prisma, now = new Date() } = {}) {
  const data = parseGuestCreate(body);
  const phoneKey = phoneKeyOf(data.phone);
  const duplicate = await findDuplicate(client, { phoneKey, email: data.email });
  if (duplicate) throw duplicateError(await describeDuplicate(client, duplicate, now));
  const profile = await client.guestProfile.create({ data: { ...data, phoneKey } });
  return getGuest(profile.id, { client, now });
}

export async function updateGuest(idValue, body, { client = prisma, now = new Date() } = {}) {
  const id = parseGuestId(idValue);
  const patch = parseGuestUpdate(body);
  const current = await client.guestProfile.findUnique({ where: { id } });
  if (!current) throw new AppError("GUEST_NOT_FOUND", "Guest not found", 404);
  const phone = "phone" in patch ? patch.phone : current.phone;
  const email = "email" in patch ? patch.email : current.email;
  if (!phone && !email) throw new AppError("INVALID_GUEST", "phone or email is required", 400);
  const phoneKey = phoneKeyOf(phone);
  const duplicate = await findDuplicate(client, {
    phoneKey: "phone" in patch ? phoneKey : null,
    email: "email" in patch ? email : null,
    excludeId: id,
  });
  if (duplicate) throw duplicateError(await describeDuplicate(client, duplicate, now));
  await client.guestProfile.update({ where: { id }, data: { ...patch, ...("phone" in patch ? { phoneKey } : {}) } });
  return getGuest(id, { client, now });
}

const csvCell = (value) => {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** CSV with a BOM so Excel opens Vietnamese names correctly. */
export async function exportGuestsCsv(query = {}, { client = prisma, now = new Date() } = {}) {
  const { segment, q } = parseGuestListQuery(query);
  const guests = (await loadGuests(client, now))
    .filter(({ profile }) => matchesQuery(profile, q))
    .map(({ guest }) => guest)
    .filter((guest) => inSegment(guest, segment))
    .sort(byActivity);
  const header = ["Ho ten", "So dien thoai", "Email", "Quoc tich", "Nhan", "Luot o", "So dem", "Tong chi tieu", "Lan o gan nhat", "Ghi chu"];
  const lines = guests.map((g) => [
    g.fullName, g.phone, g.email, g.nationality, g.tags.join(" "), g.stats.stays, g.stats.nights, g.stats.totalSpend,
    g.stats.lastStayAt ? g.stats.lastStayAt.toISOString().slice(0, 10) : "", g.note,
  ].map(csvCell).join(","));
  return `﻿${[header.join(","), ...lines].join("\r\n")}\r\n`;
}
