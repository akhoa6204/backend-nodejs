import * as roomTypeService from "../services/room-type.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { parsePageLimit } from "../utils/pagination.js";
import { success } from "../utils/response.js";

export const list = asyncHandler(async function list(req, res) {
  const paging = parsePageLimit(req, { defaultLimit: 10 });
  const { items, pagination } = await roomTypeService.listPublicRoomTypes(req.query || {}, paging);
  return success(res, items, "OK", 200, pagination);
});

export const getById = asyncHandler(async function getById(req, res) {
  return success(res, await roomTypeService.getPublicRoomType(req.params.id));
});

export const getRoomAvailable = asyncHandler(async function getRoomAvailable(req, res) {
  const data = await roomTypeService.findAvailableRoomOfType(req.params.id, req.query || {});
  return success(res, data, "OK", 200);
});
