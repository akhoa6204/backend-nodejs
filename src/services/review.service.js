const RATING_FIELDS = Object.freeze([
  "overall",
  "amenities",
  "cleanliness",
  "comfort",
  "locationScore",
  "valueForMoney",
  "hygiene",
]);

const REVIEW_FIELDS = Object.freeze({
  id: true,
  bookingId: true,
  overall: true,
  amenities: true,
  cleanliness: true,
  comfort: true,
  locationScore: true,
  valueForMoney: true,
  hygiene: true,
  comment: true,
  isActive: true,
  reply: true,
  repliedAt: true,
  createdAt: true,
  updatedAt: true,
});

const SAFE_BOOKING_SELECT = Object.freeze({
  id: true,
  bookingCode: true,
  status: true,
  checkIn: true,
  checkOut: true,
  room: {
    select: {
      id: true,
      name: true,
      roomType: { select: { id: true, name: true } },
    },
  },
});

export const PUBLIC_REVIEW_SELECT = Object.freeze({
  ...REVIEW_FIELDS,
  booking: {
    select: {
      customer: {
        select: { user: { select: { fullName: true } } },
      },
    },
  },
});

export const OWNED_REVIEW_SELECT = Object.freeze({
  ...REVIEW_FIELDS,
  booking: { select: SAFE_BOOKING_SELECT },
});

export const STAFF_REVIEW_SELECT = Object.freeze({
  ...REVIEW_FIELDS,
  booking: {
    select: {
      ...SAFE_BOOKING_SELECT,
      customer: {
        select: { user: { select: { fullName: true } } },
      },
    },
  },
});

export class ReviewReadError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "ReviewReadError";
    this.code = code;
    this.status = status;
  }
}

export class ReviewWriteError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = "ReviewWriteError";
    this.code = code;
    this.status = status;
  }
}

export function parseReviewId(value, field = "Review id") {
  const text = String(value ?? "");
  if (!/^[1-9]\d*$/.test(text)) {
    throw new ReviewReadError("INVALID_ID", `${field} must be a positive integer`);
  }
  const id = Number(text);
  if (!Number.isSafeInteger(id)) {
    throw new ReviewReadError("INVALID_ID", `${field} must be a positive integer`);
  }
  return id;
}

export function parseReviewPagination(query = {}) {
  return parsePageLimitQuery(query, {
    defaultLimit: 10,
    maxLimit: 100,
    allowNumber: true,
    createError: ({ field, reason, maxLimit }) => new ReviewReadError(
      "INVALID_PAGINATION",
      reason === "MAX_EXCEEDED"
        ? `${field} must be at most ${maxLimit}`
        : `${field} must be a positive integer`,
    ),
  });
}

const CREATE_FIELDS = Object.freeze([...RATING_FIELDS, "comment"]);

function assertExactFields(body, allowed, required) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ReviewWriteError("INVALID_BODY", "Request body must be an object", 400);
  }
  const keys = Object.keys(body);
  const unknown = keys.filter((field) => !allowed.includes(field));
  if (unknown.length) {
    throw new ReviewWriteError("UNKNOWN_FIELD", `Unknown field: ${unknown[0]}`, 400);
  }
  const missing = required.filter((field) => !Object.hasOwn(body, field));
  if (missing.length) {
    throw new ReviewWriteError("REQUIRED_FIELD", `${missing[0]} is required`, 400);
  }
}

export function parseReviewCreateBody(body) {
  assertExactFields(body, CREATE_FIELDS, CREATE_FIELDS);
  const parsed = {};
  for (const field of RATING_FIELDS) {
    const value = body[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5) {
      throw new ReviewWriteError(
        "INVALID_RATING",
        `${field} must be an integer from 1 to 5`,
        400,
      );
    }
    parsed[field] = value;
  }
  if (typeof body.comment !== "string" || !body.comment.trim()) {
    throw new ReviewWriteError("INVALID_COMMENT", "comment must be a nonblank string", 400);
  }
  parsed.comment = body.comment.trim();
  return parsed;
}

export const REVIEW_REPLY_MAX_LENGTH = 2000;

/** Body for PUT reply: { reply: string } sets it, { reply: null } removes it. */
export function parseReviewReplyBody(body) {
  assertExactFields(body, ["reply"], ["reply"]);
  if (body.reply === null) return { reply: null };
  if (typeof body.reply !== "string" || !body.reply.trim()) {
    throw new ReviewWriteError("INVALID_REPLY", "Nội dung phản hồi không được để trống", 400);
  }
  if (body.reply.trim().length > REVIEW_REPLY_MAX_LENGTH) {
    throw new ReviewWriteError("INVALID_REPLY", `Nội dung phản hồi tối đa ${REVIEW_REPLY_MAX_LENGTH} ký tự`, 400);
  }
  return { reply: body.reply.trim() };
}

export async function replyToReview(client, { reviewId, reply, actorId = null, now = new Date() }) {
  const existing = await client.review.findUnique({ where: { id: reviewId }, select: { id: true } });
  if (!existing) throw new ReviewWriteError("REVIEW_NOT_FOUND", "Review not found", 404);
  return client.review.update({
    where: { id: reviewId },
    data: reply == null
      ? { reply: null, repliedAt: null, repliedById: null }
      : { reply, repliedAt: now, repliedById: actorId },
    select: STAFF_REVIEW_SELECT,
  });
}

export function parseReviewActiveBody(body) {
  assertExactFields(body, ["active"], ["active"]);
  if (typeof body.active !== "boolean") {
    throw new ReviewWriteError("INVALID_ACTIVE", "active must be a boolean", 400);
  }
  return { active: body.active };
}

function commonReview(review) {
  return Object.fromEntries([
    ["id", review.id],
    ...RATING_FIELDS.map((field) => [field, review[field] ?? null]),
    ["comment", review.comment ?? null],
    ["reply", review.reply ? { content: review.reply, repliedAt: review.repliedAt ?? null } : null],
    ["createdAt", review.createdAt],
    ["updatedAt", review.updatedAt],
  ]);
}

function maskDisplayName(value) {
  if (typeof value !== "string" || !value.trim()) return "Guest";
  return value.trim().split(/\s+/u).map((part) => `${Array.from(part)[0]}***`).join(" ");
}

function presentBooking(booking) {
  return {
    id: booking.id,
    bookingCode: booking.bookingCode,
    status: booking.status,
    checkInDate: booking.checkIn,
    checkOutDate: booking.checkOut,
    room: {
      id: booking.room.id,
      name: booking.room.name ?? null,
      roomType: {
        id: booking.room.roomType.id,
        name: booking.room.roomType.name,
      },
    },
  };
}

export function presentPublicReview(review) {
  return {
    ...commonReview(review),
    displayName: maskDisplayName(review.booking?.customer?.user?.fullName),
  };
}

export function presentOwnedReview(review) {
  return {
    ...commonReview(review),
    bookingId: review.bookingId,
    active: review.isActive,
    booking: presentBooking(review.booking),
  };
}

export function presentStaffReview(review) {
  return {
    ...commonReview(review),
    bookingId: review.bookingId,
    active: review.isActive,
    reviewerName: review.booking?.customer?.user?.fullName ?? null,
    booking: presentBooking(review.booking),
  };
}

export function publicReviewWhere(roomTypeId) {
  return {
    isActive: true,
    booking: { room: { roomTypeId } },
  };
}

export function ownedReviewWhere(userId) {
  return {
    booking: { customer: { userId } },
  };
}

export async function listPublicReviews(client, { roomTypeId, page, limit, skip }) {
  const where = publicReviewWhere(roomTypeId);
  const [rows, total] = await Promise.all([
    client.review.findMany({
      where,
      select: PUBLIC_REVIEW_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take: limit,
    }),
    client.review.count({ where }),
  ]);
  return { rows, total };
}

export async function getPublicReviewOverview(client, roomTypeId) {
  const where = publicReviewWhere(roomTypeId);
  const result = await client.review.aggregate({
    where,
    _avg: { overall: true },
    _count: { _all: true },
  });
  return {
    avgOverall: result._avg.overall == null ? 0 : Number(result._avg.overall),
    totalReviews: result._count._all,
  };
}

export async function listOwnedReviews(client, { userId, page, limit, skip }) {
  const where = ownedReviewWhere(userId);
  const [rows, total] = await Promise.all([
    client.review.findMany({
      where,
      select: OWNED_REVIEW_SELECT,
      orderBy: { id: "desc" },
      skip,
      take: limit,
    }),
    client.review.count({ where }),
  ]);
  return { rows, total };
}

export async function getOwnedReview(client, { userId, reviewId }) {
  const review = await client.review.findFirst({
    where: { id: reviewId, ...ownedReviewWhere(userId) },
    select: OWNED_REVIEW_SELECT,
  });
  if (!review) throw new ReviewReadError("REVIEW_NOT_FOUND", "Review not found", 404);
  return review;
}

export async function listStaffReviews(client, { page, limit, skip }) {
  const [rows, total] = await Promise.all([
    client.review.findMany({
      select: STAFF_REVIEW_SELECT,
      orderBy: { id: "desc" },
      skip,
      take: limit,
    }),
    client.review.count(),
  ]);
  return { rows, total };
}

export async function getStaffReviewStats(client) {
  const [active, totalActiveReviews, totalHiddenReviews] = await Promise.all([
    client.review.aggregate({
      where: { isActive: true },
      _avg: Object.fromEntries(RATING_FIELDS.map((field) => [field, true])),
    }),
    client.review.count({ where: { isActive: true } }),
    client.review.count({ where: { isActive: false } }),
  ]);
  const average = (field) => active._avg[field] == null ? 0 : Number(active._avg[field]);
  return {
    avgOverall: average("overall"),
    avgAmenities: average("amenities"),
    avgCleanliness: average("cleanliness"),
    avgComfort: average("comfort"),
    avgLocationScore: average("locationScore"),
    avgValueForMoney: average("valueForMoney"),
    avgHygiene: average("hygiene"),
    totalActiveReviews,
    totalHiddenReviews,
  };
}

export async function createOwnedReviewInTransaction(tx, { userId, bookingId, input }) {
  if (!tx?.$queryRaw || !tx?.booking?.findFirst ||
      !tx?.review?.findUnique || !tx?.review?.create) {
    throw new ReviewWriteError(
      "INVALID_TRANSACTION_CLIENT",
      "Transaction client cannot create Review",
      500,
    );
  }

  // Booking is the serialization authority for ownership, lifecycle, and the
  // one-Review eligibility boundary. Keep this first in the lock graph.
  await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${bookingId} FOR UPDATE`;
  const booking = await tx.booking.findFirst({
    where: { id: bookingId, customer: { userId } },
    select: { id: true, status: true },
  });
  if (!booking) {
    throw new ReviewWriteError("BOOKING_NOT_FOUND", "Booking not found", 404);
  }
  if (booking.status !== "CHECKED_OUT") {
    throw new ReviewWriteError(
      "BOOKING_NOT_CHECKED_OUT",
      "Booking must be checked out before review creation",
      409,
    );
  }
  const existing = await tx.review.findUnique({
    where: { bookingId: booking.id },
    select: { id: true },
  });
  if (existing) {
    throw new ReviewWriteError("REVIEW_ALREADY_EXISTS", "Review already exists", 409);
  }
  try {
    return await tx.review.create({
      data: { bookingId: booking.id, ...input, isActive: true },
      select: OWNED_REVIEW_SELECT,
    });
  } catch (error) {
    if (error?.code === "P2002") {
      throw new ReviewWriteError("REVIEW_ALREADY_EXISTS", "Review already exists", 409);
    }
    throw error;
  }
}

export async function createOwnedReview(client, context) {
  if (!client?.$transaction) {
    throw new ReviewWriteError(
      "INVALID_PRISMA_CLIENT",
      "Prisma client cannot open a Review creation transaction",
      500,
    );
  }
  return client.$transaction(
    (tx) => createOwnedReviewInTransaction(tx, context),
    { isolationLevel: "ReadCommitted" },
  );
}

export async function updateReviewActive(client, { reviewId, active }) {
  const existing = await client.review.findUnique({
    where: { id: reviewId },
    select: { id: true },
  });
  if (!existing) throw new ReviewWriteError("REVIEW_NOT_FOUND", "Review not found", 404);
  return client.review.update({
    where: { id: reviewId },
    data: { isActive: active },
    select: STAFF_REVIEW_SELECT,
  });
}

export function mapReviewReadError(error) {
  if (error instanceof ReviewReadError) {
    return { status: error.status, message: error.message };
  }
  return { status: 500, message: "Internal server error" };
}

export function mapReviewWriteError(error) {
  if (error instanceof ReviewWriteError || error instanceof ReviewReadError) {
    return { status: error.status, message: error.message };
  }
  return { status: 500, message: "Internal server error" };
}
import { parsePageLimitQuery } from "../utils/pagination.js";

