import * as service from "../services/guest-request.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const listMine = asyncHandler(async function listMine(req, res) {
  return success(res, await service.listGuestRequestsForCustomer(req.user.id, req.params.id), "OK", 200);
});

export const createMine = asyncHandler(async function createMine(req, res) {
  return success(res, await service.createGuestRequestForCustomer(req.user.id, req.params.id, req.body), "Đã gửi yêu cầu", 201);
});

export const cancelMine = asyncHandler(async function cancelMine(req, res) {
  return success(res, await service.cancelGuestRequestForCustomer(req.user.id, req.params.id, req.params.requestId), "Đã huỷ yêu cầu", 200);
});

export const list = asyncHandler(async function list(req, res) {
  const { items, summary, pagination } = await service.listGuestRequests(req.query);
  return success(res, { items, summary }, "OK", 200, pagination);
});

export const create = asyncHandler(async function create(req, res) {
  return success(res, await service.createGuestRequestByStaff(req.body, { userId: req.user?.id ?? null }), "Đã ghi nhận yêu cầu", 201);
});

export const update = asyncHandler(async function update(req, res) {
  return success(res, await service.updateGuestRequest(req.params.id, req.body, { userId: req.user?.id ?? null }), "Đã cập nhật yêu cầu", 200);
});
