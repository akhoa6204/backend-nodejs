import { Router } from "express";
import * as AuditController from "../controllers/audit.controller.js";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";

/** /api/staff/audit-logs: who changed what and when. Managers only. */
export const auditRouter = Router();
auditRouter.get("/", auth(true), requirePermission("AUDIT_LOG_READ"), AuditController.list);
auditRouter.get("/filters", auth(true), requirePermission("AUDIT_LOG_READ"), AuditController.filters);
