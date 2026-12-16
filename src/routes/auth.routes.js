import { Router } from "express";
import { auth } from "../middlewares/auth.middleware.js";
import {
  changePassword,
  introspect,
  login,
  logout,
  me,
  refresh,
  register,
  requestPasswordReset,
  resetPassword,
  updateAccount,
} from "../controllers/auth.controller.js";
export const authRouter = Router();
authRouter.post("/register", register);
authRouter.post("/login", login);
authRouter.post("/introspect", introspect);
authRouter.post("/logout", logout);
authRouter.post("/refresh", refresh);
authRouter.post("/password-reset-requests", requestPasswordReset);
authRouter.post("/password-resets", resetPassword);

export const meRouter = Router();
meRouter.get("/", auth(true), me);
meRouter.patch("/", auth(true), updateAccount);
meRouter.patch("/password", auth(true), changePassword);
