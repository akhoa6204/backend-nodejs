import * as guestService from "../services/guest.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { attachment, success } from "../utils/response.js";

export const list = asyncHandler(async function list(req, res) {
  const { items, pagination } = await guestService.listGuests(req.query);
  return success(res, items, "OK", 200, pagination);
});

export const summary = asyncHandler(async function summary(req, res) {
  return success(res, await guestService.getGuestSummary(), "OK", 200);
});

export const lookup = asyncHandler(async function lookup(req, res) {
  return success(res, await guestService.lookupGuest(req.query), "OK", 200);
});

export const exportCsv = asyncHandler(async function exportCsv(req, res) {
  const csv = await guestService.exportGuestsCsv(req.query);
  return attachment(res, csv, { filename: "khach-hang.csv", contentType: "text/csv; charset=utf-8" });
});

export const detail = asyncHandler(async function detail(req, res) {
  return success(res, await guestService.getGuest(req.params.id), "OK", 200);
});

export const create = asyncHandler(async function create(req, res) {
  return success(res, await guestService.createGuest(req.body), "Guest created", 201);
});

export const update = asyncHandler(async function update(req, res) {
  return success(res, await guestService.updateGuest(req.params.id, req.body), "Guest updated", 200);
});
