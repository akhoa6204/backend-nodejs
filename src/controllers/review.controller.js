import { prisma } from "../config/prisma.js";
import { buildOffsetMeta } from "../utils/pagination.js";
import { bad, success } from "../utils/response.js";
import baseLogger from "../utils/logger.js";
import {
  createOwnedReview, getOwnedReview, getPublicReviewOverview, getStaffReviewStats,
  listOwnedReviews, listPublicReviews, listStaffReviews,
  mapReviewReadError, mapReviewWriteError,
  parseReviewActiveBody, parseReviewCreateBody, parseReviewId, parseReviewReplyBody, replyToReview,
  parseReviewPagination, presentOwnedReview, presentPublicReview,
  presentStaffReview, updateReviewActive,
} from "../services/review.service.js";

const logger = baseLogger.child({ module: "ReviewController" });

function failure(res, error, log, context, message, mapper) {
  const mapped = mapper(error);
  if (mapped.status < 500) return bad(res, mapped.message, mapped.status);
  log.error({ err: error, ...context }, message);
  return bad(res, mapped.message, mapped.status);
}

export function createReviewReadHandlers(client = prisma, log = logger) {
  return {
    async listPublic(req, res) {
      try {
        const roomTypeId = parseReviewId(req.params.roomTypeId ?? req.params.id, "Room Type id");
        const pagination = parseReviewPagination(req.query);
        const { rows, total } = await listPublicReviews(client, { roomTypeId, ...pagination });
        return success(res, rows.map(presentPublicReview), "OK", 200,
          buildOffsetMeta({ ...pagination, total }));
      } catch (error) {
        return failure(res, error, log, {
          roomTypeId: req.params?.roomTypeId ?? req.params?.id,
          page: req.query?.page, limit: req.query?.limit,
        }, "List public reviews failed", mapReviewReadError);
      }
    },
    async publicOverview(req, res) {
      try {
        const roomTypeId = parseReviewId(req.params.roomTypeId ?? req.params.id, "Room Type id");
        return success(res, await getPublicReviewOverview(client, roomTypeId), "OK", 200);
      } catch (error) {
        return failure(res, error, log, {
          roomTypeId: req.params?.roomTypeId ?? req.params?.id,
        }, "Get public review overview failed", mapReviewReadError);
      }
    },
    async listMine(req, res) {
      try {
        const userId = parseReviewId(req.user?.id, "User id");
        const pagination = parseReviewPagination(req.query);
        const { rows, total } = await listOwnedReviews(client, { userId, ...pagination });
        return success(res, rows.map(presentOwnedReview), "OK", 200,
          buildOffsetMeta({ ...pagination, total }));
      } catch (error) {
        return failure(res, error, log, {
          userId: req.user?.id, page: req.query?.page, limit: req.query?.limit,
        }, "List owned reviews failed", mapReviewReadError);
      }
    },
    async getMine(req, res) {
      try {
        const userId = parseReviewId(req.user?.id, "User id");
        const reviewId = parseReviewId(req.params.id);
        const review = await getOwnedReview(client, { userId, reviewId });
        return success(res, presentOwnedReview(review), "OK", 200);
      } catch (error) {
        return failure(res, error, log, {
          userId: req.user?.id, reviewId: req.params?.id,
        }, "Get owned review failed", mapReviewReadError);
      }
    },
    async listStaff(req, res) {
      try {
        const pagination = parseReviewPagination(req.query);
        const { rows, total } = await listStaffReviews(client, pagination);
        return success(res, rows.map(presentStaffReview), "OK", 200,
          buildOffsetMeta({ ...pagination, total }));
      } catch (error) {
        return failure(res, error, log, {
          userId: req.user?.id, page: req.query?.page, limit: req.query?.limit,
        }, "List staff reviews failed", mapReviewReadError);
      }
    },
    async staffStats(req, res) {
      try {
        return success(res, await getStaffReviewStats(client), "OK", 200);
      } catch (error) {
        return failure(res, error, log, { userId: req.user?.id },
          "Get staff review stats failed", mapReviewReadError);
      }
    },
  };
}

export const { listPublic, publicOverview, listMine, getMine, listStaff, staffStats }
  = createReviewReadHandlers();

export function createReviewWriteHandlers(client = prisma, log = logger) {
  async function persist(req, res, bookingId, input) {
    try {
      const userId = parseReviewId(req.user?.id, "User id");
      const review = await createOwnedReview(client, { userId, bookingId, input });
      return success(res, presentOwnedReview(review), "Review created successfully", 201);
    } catch (error) {
      return failure(res, error, log, { userId: req.user?.id, bookingId },
        "Create Review failed", mapReviewWriteError);
    }
  }
  return {
    async create(req, res) {
      try {
        const bookingId = parseReviewId(req.params?.bookingId, "Booking id");
        return persist(req, res, bookingId, parseReviewCreateBody(req.body));
      } catch (error) {
        return failure(res, error, log, {
          userId: req.user?.id, bookingId: req.params?.bookingId,
        }, "Validate Review creation failed", mapReviewWriteError);
      }
    },
    async updateActive(req, res) {
      try {
        const reviewId = parseReviewId(req.params?.id);
        const { active } = parseReviewActiveBody(req.body);
        const review = await updateReviewActive(client, { reviewId, active });
        return success(res, presentStaffReview(review), "OK", 200);
      } catch (error) {
        return failure(res, error, log, {
          userId: req.user?.id, reviewId: req.params?.id,
        }, "Update Review visibility failed", mapReviewWriteError);
      }
    },
    async reply(req, res) {
      try {
        const reviewId = parseReviewId(req.params?.id);
        const { reply } = parseReviewReplyBody(req.body);
        const review = await replyToReview(client, { reviewId, reply, actorId: req.user?.id ?? null });
        return success(res, presentStaffReview(review), "OK", 200);
      } catch (error) {
        return failure(res, error, log, {
          userId: req.user?.id, reviewId: req.params?.id,
        }, "Reply to Review failed", mapReviewWriteError);
      }
    },
  };
}

export const { create, updateActive, reply } = createReviewWriteHandlers();
