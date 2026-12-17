import { Router } from "express";
import * as SettingController from "../controllers/setting.controller.js";
import { auth, requirePermission, requireRoles } from "../middlewares/auth.middleware.js";
import { SETTING_GROUPS } from "../validators/setting.validator.js";

/** Pins the settings group for the route so each group has its own concrete path. */
const forGroup = (group) => function settingGroup(req, res, next) {
  res.locals.settingGroup = group;
  next();
};

/** GET /api/settings/public: hotel info and guest-facing policy for the website. */
export const publicSettingsRouter = Router();
publicSettingsRouter.get("/public", SettingController.getPublic);

/** /api/staff/settings: read configuration (front desk needs payment methods, policy). */
export const staffSettingsRouter = Router();
staffSettingsRouter.get("/", auth(true), requirePermission("SETTING_READ"), SettingController.list);
/** What each staff role can do, in plain capabilities (read-only; roles are fixed in code). */
staffSettingsRouter.get("/roles", auth(true), requireRoles(["ADMIN", "MANAGER"]), SettingController.roles);

/** /api/admin/settings: change configuration (admin and manager). */
export const adminSettingsRouter = Router();

/** Renders an email template draft with sample booking data for the editor. */
adminSettingsRouter.post("/emailTemplates/preview", auth(true), requirePermission("SETTING_UPDATE"), SettingController.previewEmail);

for (const group of SETTING_GROUPS) {
  staffSettingsRouter.get(`/${group}`, auth(true), requirePermission("SETTING_READ"), forGroup(group), SettingController.getGroup);
  adminSettingsRouter.patch(`/${group}`, auth(true), requirePermission("SETTING_UPDATE"), forGroup(group), SettingController.updateGroup);
}
