import * as pricingService from "../services/pricing.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const calendar = asyncHandler(async function calendar(req, res) {
  return success(res, await pricingService.getPricingCalendar(req.query), "OK", 200);
});

export const saveRates = asyncHandler(async function saveRates(req, res) {
  return success(res, await pricingService.saveRates(req.body, { userId: req.user?.id ?? null }), "Rates saved", 200);
});

export const bulkRates = asyncHandler(async function bulkRates(req, res) {
  const result = await pricingService.bulkUpdateRates(req.body, { userId: req.user?.id ?? null });
  return success(res, result, result.preview ? "Preview" : "Rates updated", 200);
});

export const listRules = asyncHandler(async function listRules(req, res) {
  return success(res, await pricingService.listPricingRules(), "OK", 200);
});

export const createRule = asyncHandler(async function createRule(req, res) {
  return success(res, await pricingService.createPricingRule(req.body), "Pricing rule created", 201);
});

export const updateRule = asyncHandler(async function updateRule(req, res) {
  return success(res, await pricingService.updatePricingRule(req.params.id, req.body), "Pricing rule updated", 200);
});

export const deleteRule = asyncHandler(async function deleteRule(req, res) {
  return success(res, await pricingService.deletePricingRule(req.params.id), "Pricing rule deleted", 200);
});
