import * as roomTypeService from "../services/room-type.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { parsePageLimit } from "../utils/pagination.js";
import { success } from "../utils/response.js";

const uploadContext = (req) => ({
  body: req.body || {},
  files: req.files || [],
  userId: req.user?.id,
});

export const create = asyncHandler(async function create(req, res) {
  const roomType = await roomTypeService.createRoomType(uploadContext(req));
  return success(res, roomType, "Tạo loại phòng thành công");
});

export const list = asyncHandler(async function list(req, res) {
  const { page, limit, skip } = parsePageLimit(req, { defaultLimit: 10 });
  const { items, pagination } = await roomTypeService.listRoomTypes({
    search: req.query.q, page, limit, skip,
  });
  return success(res, items, "OK", 200, pagination);
});

export const getById = asyncHandler(async function getById(req, res) {
  return success(res, await roomTypeService.getRoomType(req.params.id));
});

export const update = asyncHandler(async function update(req, res) {
  const roomType = await roomTypeService.updateRoomType(req.params.id, uploadContext(req));
  return success(res, roomType, "Cập nhật loại phòng thành công");
});

export const remove = asyncHandler(async function remove(req, res) {
  await roomTypeService.deactivateRoomType(req.params.id);
  return success(res, null, "Xóa loại phòng thành công");
});
