import crypto from "crypto";
import bcrypt from "bcryptjs";
import { prisma } from "../config/prisma.js";
import { AUTH_USER_STATE_SELECT, SAFE_USER_SELECT, presentUser } from "../presenters/auth.presenter.js";
import { AuthDomainError } from "../validators/auth.validator.js";
import {
  createAccessToken,
  getUserRoles,
  verifyAccessToken,
  verifyRefreshableToken,
} from "./auth-token.service.js";
import { sendResetPasswordEmail } from "../integrations/mail/password-reset-email.js";

const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;

const findAuthUser = (email, client = prisma) => client.user.findUnique({
  where: { email },
  include: { staff: { select: { position: true, isAdmin: true } } },
});

const isRevoked = async (jti, client = prisma) =>
  Boolean(await client.invalidatedToken.findUnique({ where: { id: jti } }));

export const createPasswordResetToken = () =>
  crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");

export async function registerAccount(input, client = prisma) {
  const existed = await client.user.findUnique({ where: { email: input.email } });
  if (existed) throw new AuthDomainError("Email đã tồn tại", 409, "EMAIL_EXISTS");

  const passwordHash = await bcrypt.hash(input.password, 10);
  const user = await client.$transaction(async (tx) => {
    const newUser = await tx.user.create({
      data: {
        fullName: input.fullName,
        email: input.email,
        passwordHash,
        phone: input.phone,
        dob: input.dob,
      },
    });
    await tx.customer.create({ data: { userId: newUser.id } });
    return newUser;
  });
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phone: user.phone,
    dob: user.dob,
    role: { name: "USER", description: null, permissions: [] },
  };
}

export async function authenticateCredentials(
  { email, password },
  client = prisma,
  { comparePassword = bcrypt.compare } = {},
) {
  const user = await findAuthUser(email, client);
  if (!user)
    throw new AuthDomainError("User not found", 404, "USER_NOT_FOUND");
  if (!await comparePassword(password, user.passwordHash) || !user.isActive)
    throw new AuthDomainError("Unauthenticated", 401, "UNAUTHENTICATED");

  const { role, roleName } = getUserRoles(user);
  return {
    authenticated: true,
    token: createAccessToken(user),
    user: {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role,
      roleName,
      active: user.isActive,
    },
  };
}

export async function introspectAccessToken(token, client = prisma) {
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    return { valid: false };
  }
  const userId = Number(payload.sub);
  if (!Number.isSafeInteger(userId) || userId <= 0) return { valid: false };
  const [revoked, user] = await Promise.all([
    isRevoked(payload.jti, client),
    client.user.findUnique({ where: { id: userId }, select: AUTH_USER_STATE_SELECT }),
  ]);
  let roleValid = false;
  if (user?.isActive) {
    try {
      getUserRoles(user);
      roleValid = true;
    } catch {
      roleValid = false;
    }
  }
  return { valid: !revoked && roleValid };
}

export async function revokeToken(token, client = prisma) {
  let payload;
  try {
    payload = verifyRefreshableToken(token);
  } catch {
    return;
  }
  await client.invalidatedToken.upsert({
    where: { id: payload.jti },
    update: { expiryTime: new Date(payload.exp * 1000) },
    create: { id: payload.jti, expiryTime: new Date(payload.exp * 1000) },
  });
}

export async function refreshAccessToken(token, client = prisma) {
  let payload;
  try {
    payload = verifyRefreshableToken(token);
  } catch {
    throw new AuthDomainError("Unauthenticated", 401, "UNAUTHENTICATED");
  }

  try {
    const user = await client.$transaction(async (tx) => {
      if (await isRevoked(payload.jti, tx))
        throw new AuthDomainError("Unauthenticated", 401, "TOKEN_REVOKED");
      const found = await tx.user.findUnique({
        where: { id: Number(payload.sub) },
        include: { staff: { select: { position: true, isAdmin: true } } },
      });
      if (!found) throw new AuthDomainError("User not found", 404, "USER_NOT_FOUND");
      if (!found.isActive)
        throw new AuthDomainError("Unauthenticated", 401, "USER_INACTIVE");
      try {
        getUserRoles(found);
      } catch {
        throw new AuthDomainError("Unauthenticated", 401, "INVALID_ROLE");
      }
      await tx.invalidatedToken.create({
        data: { id: payload.jti, expiryTime: new Date(payload.exp * 1000) },
      });
      return found;
    });
    return { authenticated: true, token: createAccessToken(user) };
  } catch (error) {
    if (error?.code === "P2002")
      throw new AuthDomainError("Unauthenticated", 401, "TOKEN_REVOKED");
    throw error;
  }
}

export async function createPasswordResetRequest(
  { email, locale },
  { client = prisma, sendEmail = sendResetPasswordEmail, now = () => Date.now() } = {},
) {
  const user = await client.user.findUnique({ where: { email } });
  if (!user) throw new AuthDomainError("User not found", 404, "USER_NOT_FOUND");

  await client.passwordResetToken.deleteMany({ where: { userId: user.id } });
  const token = createPasswordResetToken();
  await client.passwordResetToken.create({
    data: {
      userId: user.id,
      token,
      expiresAt: new Date(now() + RESET_TOKEN_TTL_MS),
    },
  });
  await sendEmail({ to: user.email, token, locale });
  return { accepted: true };
}

export async function replacePasswordFromReset(
  { token, password },
  { client = prisma, now = new Date() } = {},
) {
  const record = await client.passwordResetToken.findUnique({
    where: { token },
  });
  if (!record || record.used || record.expiresAt <= now)
    throw new AuthDomainError("Invalid or expired token", 400, "INVALID_RESET_TOKEN");
  const passwordHash = await bcrypt.hash(password, 10);
  await client.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: record.userId },
      data: { passwordHash },
    });
    await tx.passwordResetToken.update({
      where: { id: record.id },
      data: { used: true },
    });
  });
}

export async function getCurrentProfile(userId, client = prisma) {
  const user = await client.user.findUnique({
    where: { id: userId },
    select: SAFE_USER_SELECT,
  });
  if (!user) throw new AuthDomainError("User not found", 404, "USER_NOT_FOUND");
  return presentUser(user);
}

export async function changeCurrentPassword(
  userId,
  { currentPassword, newPassword },
  client = prisma,
) {
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { id: true, passwordHash: true },
  });
  if (!user)
    throw new AuthDomainError("Không tìm thấy người dùng.", 404, "USER_NOT_FOUND");
  if (!await bcrypt.compare(currentPassword, user.passwordHash))
    throw new AuthDomainError("Current password is incorrect");
  const passwordHash = await bcrypt.hash(newPassword, 10);
  await client.user.update({ where: { id: userId }, data: { passwordHash } });
}

export async function updateCurrentProfile(userId, data, client = prisma) {
  const current = await client.user.findUnique({
    where: { id: userId },
    select: SAFE_USER_SELECT,
  });
  if (!current) throw new AuthDomainError("User not found", 404, "USER_NOT_FOUND");
  if (data.email !== undefined) {
    const owner = await client.user.findUnique({
      where: { email: data.email },
      select: { id: true },
    });
    if (owner && owner.id !== userId)
      throw new AuthDomainError("Email already exists", 409, "EMAIL_EXISTS");
  }
  const user = await client.user.update({
    where: { id: userId },
    data,
    select: SAFE_USER_SELECT,
  });
  return presentUser(user);
}

export async function loadCurrentAuthUser(client, userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  return client.user.findUnique({
    where: { id: userId },
    select: AUTH_USER_STATE_SELECT,
  });
}
