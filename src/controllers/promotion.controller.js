import * as promotionService from "../services/promotion.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { parsePageLimit } from "../utils/pagination.js";
import { success } from "../utils/response.js";

export const list = asyncHandler(async function list(req, res) {
  const { page, limit, skip } = parsePageLimit(req, { defaultLimit: 10 });
  const { items, pagination } = await promotionService.listPromotions({
    page, limit, skip, q: req.query.q,
  });
  return success(res, items, "OK", 200, pagination);
});

export const getById = asyncHandler(async function getById(req, res) {
  return success(res, await promotionService.getPromotion(req.params.id));
});

export const create = asyncHandler(async function create(req, res) {
  const promotion = await promotionService.createPromotion(req.body || {});
  return success(res, promotion, "Promotion created successfully", 201);
});

export const update = asyncHandler(async function update(req, res) {
  const promotion = await promotionService.updatePromotion(req.params.id, req.body || {});
  return success(res, promotion, "Promotion updated successfully");
});

export const remove = asyncHandler(async function remove(req, res) {
  await promotionService.deactivatePromotion(req.params.id);
  return success(res, null, "Delete Promotion Successfully");
});
