import { listAmenities } from "../services/amenity.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const list = asyncHandler(async function list(req, res) {
  const { items, pagination } = await listAmenities(req.query);
  return success(res, items, "OK", 200, pagination);
});
