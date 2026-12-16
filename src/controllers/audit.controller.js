import * as auditService from "../services/audit.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const list = asyncHandler(async function list(req, res) {
  const { items, pagination } = await auditService.listAuditLogs(req.query);
  return success(res, items, "OK", 200, pagination);
});

export const filters = asyncHandler(async function filters(req, res) {
  return success(res, await auditService.getAuditFilters(), "OK", 200);
});
