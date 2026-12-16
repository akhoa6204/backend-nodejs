import { Router } from "express";
import * as AttendanceController from "../controllers/attendance.controller.js";
import { auth, requireRoles } from "../middlewares/auth.middleware.js";

const managers = [auth(true), requireRoles(["ADMIN", "MANAGER"])];
const anyStaff = [auth(true), requireRoles(["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"])];

/** /api/staff/attendance: clock-in/out per shift and the timesheet. */
export const attendanceRouter = Router();
attendanceRouter.get("/", ...managers, AttendanceController.day);
attendanceRouter.get("/export", ...managers, AttendanceController.exportXlsx);
attendanceRouter.get("/me", ...anyStaff, AttendanceController.mine);
attendanceRouter.post("/check-in", ...anyStaff, AttendanceController.checkIn);
attendanceRouter.post("/check-out", ...anyStaff, AttendanceController.checkOut);
attendanceRouter.patch("/:assignmentId", ...managers, AttendanceController.correct);
