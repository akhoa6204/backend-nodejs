import { Router } from "express";
import * as EmployeesController from "./controller.js";
import { auth, requirePermission } from "../middleware/auth.js";
export const staffEmployeesRouter = Router();

staffEmployeesRouter.get(
  "/",
  auth(true),
  requirePermission("USER_READ"),
  EmployeesController.list,
);

staffEmployeesRouter.post(
  "/",
  auth(true),
  requirePermission("USER_CREATE"),
  EmployeesController.create,
);

staffEmployeesRouter.patch(
  "/:id",
  auth(true),
  requirePermission("USER_UPDATE"),
  EmployeesController.update,
);

staffEmployeesRouter.patch(
  "/:id/password",
  auth(true),
  requirePermission("USER_UPDATE"),
  EmployeesController.changePassword,
);

staffEmployeesRouter.get(
  "/:id",
  auth(true),
  requirePermission("USER_READ"),
  EmployeesController.getById,
);
