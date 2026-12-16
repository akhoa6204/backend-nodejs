import * as reportService from "../services/report.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { attachment, success } from "../utils/response.js";

export const monthly = asyncHandler(async function monthly(req, res) {
  return success(res, await reportService.getMonthlyReport(req.query), "OK", 200);
});

export const exportXlsx = asyncHandler(async function exportXlsx(req, res) {
  const { filename, buffer } = await reportService.exportMonthlyReportXlsx(req.query);
  return attachment(res, buffer, { filename, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
});
