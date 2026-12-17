import { getBookingGuestProfile, globalSearch, parseSearchQuery } from "../services/search.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const search = asyncHandler(async function search(req, res) {
  const input = parseSearchQuery(req.query);
  return success(res, await globalSearch(input, { role: req.user.roleName || req.user.role }), "OK", 200);
});

export const bookingGuest = asyncHandler(async function bookingGuest(req, res) {
  return success(res, await getBookingGuestProfile(req.params.bookingId), "OK", 200);
});
