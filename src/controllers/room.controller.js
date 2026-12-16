import { parseAvailabilityDates } from "../validators/room.validator.js";
import * as roomService from "../services/room.service.js";
import { AppError } from "../utils/app-error.js";
import { asyncHandler } from "../utils/async-handler.js";
import { parsePageLimit } from "../utils/pagination.js";
import { success } from "../utils/response.js";

export const quote = asyncHandler(async function quote(req, res) {
  return success(res, await roomService.quoteRoom(req.body || {}));
});

export const list = asyncHandler(async function list(req, res) {
  const { roomTypeId, q } = req.query;
  const parsedRoomTypeId = roomTypeId === undefined ? null : Number(roomTypeId);
  if (roomTypeId !== undefined && !(Number.isInteger(parsedRoomTypeId) && parsedRoomTypeId > 0)) {
    throw new AppError("INVALID_ROOM_TYPE_ID", "Invalid roomTypeId", 400);
  }
  const { page, limit, skip } = parsePageLimit(req, { defaultLimit: 6 });
  const dates = parseAvailabilityDates(req.query);
  if (dates.error) throw new AppError("INVALID_DATES", dates.error, 400);

  const { items, pagination } = await roomService.listRooms({
    search: q || "", roomTypeId: parsedRoomTypeId, dates, page, limit, skip,
  });
  return success(res, items, "OK", 200, pagination);
});

export const getById = asyncHandler(async function getById(req, res) {
  return success(res, await roomService.getPublicRoom(req.params.id));
});
