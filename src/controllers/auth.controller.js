import { bad, success } from "../utils/response.js";
import baseLogger from "../utils/logger.js";
import {
  AuthDomainError,
  parseChangePasswordBody,
  parseLoginBody,
  parsePasswordResetBody,
  parsePasswordResetRequestBody,
  parseProfileUpdateBody,
  parseRegisterBody,
} from "../validators/auth.validator.js";
import {
  authenticateCredentials,
  changeCurrentPassword,
  createPasswordResetRequest,
  getCurrentProfile,
  introspectAccessToken,
  refreshAccessToken,
  registerAccount,
  replacePasswordFromReset,
  revokeToken,
  updateCurrentProfile,
} from "../services/auth.service.js";
const logger = baseLogger.child({ module: "AuthController" });

const safeFailure = (error, context = {}) => ({
  ...context,
  errorType: error?.name || "Error",
  errorCode: typeof error?.code === "string" ? error.code : undefined,
});

function expected(res, error) {
  if (!(error instanceof AuthDomainError)) return false;
  bad(res, error.message, error.status);
  return true;
}

export async function register(req, res) {
  try {
    const user = await registerAccount(parseRegisterBody(req.body));
    return success(res, user, "Đăng ký tài khoản thành công", 200);
  } catch (error) {
    if (expected(res, error)) return;
    if (error?.code === "P2002") return bad(res, "Email already exists", 409);
    logger.error(safeFailure(error), "Register failed");
    return bad(res, "Internal server error", 500);
  }
}

export async function login(req, res) {
  try {
    const result = await authenticateCredentials(parseLoginBody(req.body));
    return success(res, result, "Đăng nhập thành công");
  } catch (error) {
    if (expected(res, error)) return;
    logger.error(safeFailure(error), "Login failed");
    return bad(res, "Internal server error", 500);
  }
}

export async function introspect(req, res) {
  try {
    return success(res, await introspectAccessToken(req.body?.token));
  } catch (error) {
    logger.error(safeFailure(error), "Token introspection failed");
    return bad(res, "Internal server error", 500);
  }
}

export async function logout(req, res) {
  try {
    await revokeToken(req.body?.token);
    return success(res, null, "Successfully logged out");
  } catch (error) {
    logger.error(safeFailure(error), "Logout failed");
    return bad(res, "Internal server error", 500);
  }
}

export async function refresh(req, res) {
  try {
    return success(
      res,
      await refreshAccessToken(req.body?.token),
      "Successfully refreshed token",
    );
  } catch (error) {
    if (expected(res, error)) return;
    logger.error(safeFailure(error), "Refresh failed");
    return bad(res, "Internal server error", 500);
  }
}

export async function requestPasswordReset(req, res) {
  try {
    await createPasswordResetRequest(parsePasswordResetRequestBody(req.body));
    return success(res, null, "Successfully created password reset request", 200);
  } catch (error) {
    if (expected(res, error)) return;
    logger.error(safeFailure(error), "Password reset request failed");
    return bad(res, "Internal server error", 500);
  }
}

export async function resetPassword(req, res) {
  try {
    await replacePasswordFromReset(parsePasswordResetBody(req.body));
    return success(res, null, "Successfully reset password");
  } catch (error) {
    if (expected(res, error)) return;
    logger.error(safeFailure(error), "Reset password failed");
    return bad(res, "Internal server error", 500);
  }
}

export async function me(req, res) {
  try {
    return success(res, await getCurrentProfile(req.user.id));
  } catch (error) {
    if (expected(res, error)) return;
    logger.error(safeFailure(error, { userId: req.user?.id }), "Get current user failed");
    return bad(res, "Lỗi máy chủ", 500);
  }
}

export async function changePassword(req, res) {
  try {
    await changeCurrentPassword(req.user.id, parseChangePasswordBody(req.body));
    return success(res, null, "Password updated successfully");
  } catch (error) {
    if (expected(res, error)) return;
    logger.error(safeFailure(error, { userId: req.user?.id }), "Change password failed");
    return bad(res, "Lỗi server.", 500);
  }
}

export async function updateAccount(req, res) {
  try {
    const user = await updateCurrentProfile(
      req.user.id,
      parseProfileUpdateBody(req.body),
    );
    return success(res, user, "Profile updated successfully");
  } catch (error) {
    if (expected(res, error)) return;
    if (error?.code === "P2002") return bad(res, "Email already exists", 409);
    logger.error(safeFailure(error, { userId: req.user?.id }), "Update account failed");
    return bad(res, "Lỗi server.", 500);
  }
}
