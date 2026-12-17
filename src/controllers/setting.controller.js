import { capabilityMatrix } from "../constants/permissions.js";
import * as settingService from "../services/setting.service.js";
import { previewGuestEmail } from "../services/guest-email.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const list = asyncHandler(async function list(req, res) {
  return success(res, await settingService.getAllSettings(), "OK", 200);
});

export const getGroup = asyncHandler(async function getGroup(req, res) {
  return success(res, await settingService.getSettingGroup(res.locals.settingGroup), "OK", 200);
});

export const updateGroup = asyncHandler(async function updateGroup(req, res) {
  const data = await settingService.updateSettingGroup(res.locals.settingGroup, req.body, {
    userId: req.user?.id,
  });
  return success(res, data, "Settings updated successfully", 200);
});

export const previewEmail = asyncHandler(async function previewEmail(req, res) {
  return success(res, await previewGuestEmail(req.body), "OK", 200);
});

export const getPublic = asyncHandler(async function getPublic(req, res) {
  return success(res, await settingService.getPublicSettings(), "OK", 200);
});

export const roles = asyncHandler(async function roles(req, res) {
  return success(res, { roles: ["MANAGER", "RECEPTIONIST", "HOUSEKEEPING"], capabilities: capabilityMatrix() }, "OK", 200);
});
