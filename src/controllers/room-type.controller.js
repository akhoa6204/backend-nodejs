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
