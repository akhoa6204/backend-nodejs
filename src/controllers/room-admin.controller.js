import { parseAvailabilityDates } from "../validators/room.validator.js";
import * as roomService from "../services/room.service.js";
import { AppError } from "../utils/app-error.js";
import { asyncHandler } from "../utils/async-handler.js";
import { parsePageLimit } from "../utils/pagination.js";
import { success } from "../utils/response.js";

export const create = asyncHandler(async function create(req, res) {
  const room = await roomService.createRoom(req.body || {});
  return success(res, room, "Tạo phòng thành công");
});

export const list = asyncHandler(async function list(req, res) {
  const { q = "", roomTypeId } = req.query || {};
  const parsedRoomTypeId = roomTypeId === undefined ? null : Number(roomTypeId);
  if (roomTypeId !== undefined && !(Number.isInteger(parsedRoomTypeId) && parsedRoomTypeId > 0)) {
    throw new AppError("INVALID_ROOM_TYPE_ID", "roomTypeId is invalid", 400);
  }
  const dates = parseAvailabilityDates(req.query);
  if (dates.error) throw new AppError("INVALID_DATES", dates.error, 400);
  const { page, limit, skip } = parsePageLimit(req, { defaultLimit: 10 });

  const floor = req.query.floor === undefined || req.query.floor === "" ? null : Number(req.query.floor);
  if (floor != null && !Number.isInteger(floor)) throw new AppError("INVALID_FLOOR", "floor must be an integer", 400);
  const { items, pagination } = await roomService.listRooms({
    search: String(q).trim(), roomTypeId: parsedRoomTypeId, dates, floor, page, limit, skip,
  });
  return success(res, items, "OK", 200, pagination);
});

export const getById = asyncHandler(async function getById(req, res) {
  return success(res, await roomService.getRoom(req.params.id));
});

export const update = asyncHandler(async function update(req, res) {
  const room = await roomService.updateRoom(req.params.id, req.body || {});
  return success(res, room, "Cập nhật phòng thành công");
});

export const remove = asyncHandler(async function remove(req, res) {
  await roomService.deactivateRoom(req.params.id);
  return success(res, null, "Xóa phòng thành công");
});

export const updateStatus = asyncHandler(async function updateStatus(req, res) {
  const { room, changed } = await roomService.updateRoomStatus(req.params.id, req.body || {});
  return success(res, room, changed ? "Room status updated" : "Room status unchanged");
});
