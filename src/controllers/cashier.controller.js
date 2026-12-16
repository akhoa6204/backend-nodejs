import * as cashierService from "../services/cashier.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const day = asyncHandler(async function day(req, res) {
  return success(res, await cashierService.getCashierDay(req.query), "OK", 200);
});

export const lookup = asyncHandler(async function lookup(req, res) {
  return success(res, await cashierService.lookupCashierBooking(req.query), "OK", 200);
});

export const closeShift = asyncHandler(async function closeShift(req, res) {
  return success(res, await cashierService.closeCashierShift(req.body, { userId: req.user?.id ?? null }), "Shift closed", 201);
});

export const issueEInvoice = asyncHandler(async function issueEInvoice(req, res) {
  return success(res, await cashierService.issueEInvoice(req.body, { userId: req.user?.id ?? null }), "VAT invoice recorded", 201);
});
