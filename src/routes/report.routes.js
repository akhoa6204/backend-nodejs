import { Router } from "express";
import * as ReportController from "../controllers/report.controller.js";
import { auth, requireRoles } from "../middlewares/auth.middleware.js";

const managers = [auth(true), requireRoles(["ADMIN", "MANAGER"])];

/** /api/staff/reports: monthly business report. Managers only. */
export const reportRouter = Router();
reportRouter.get("/", ...managers, ReportController.monthly);
reportRouter.get("/export", ...managers, ReportController.exportXlsx);
