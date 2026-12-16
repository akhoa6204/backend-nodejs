import * as attendanceService from "../services/attendance.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { attachment, success } from "../utils/response.js";

export const day = asyncHandler(async function day(req, res) {
  return success(res, await attendanceService.getAttendanceDay(req.query), "OK", 200);
});

export const mine = asyncHandler(async function mine(req, res) {
  return success(res, await attendanceService.getMyAttendance(req.user.id), "OK", 200);
});

export const checkIn = asyncHandler(async function checkIn(req, res) {
  return success(res, await attendanceService.checkIn(req.user.id), "Clocked in", 200);
});

export const checkOut = asyncHandler(async function checkOut(req, res) {
  return success(res, await attendanceService.checkOut(req.user.id), "Clocked out", 200);
});

export const correct = asyncHandler(async function correct(req, res) {
  return success(res, await attendanceService.correctAttendance(req.params.assignmentId, req.body, { editorId: req.user.id }), "Attendance corrected", 200);
});

export const exportXlsx = asyncHandler(async function exportXlsx(req, res) {
  const { month, buffer } = await attendanceService.exportAttendanceXlsx(req.query);
  return attachment(res, buffer, { filename: `bang-cong-${month.slice(5)}-${month.slice(0, 4)}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
});
