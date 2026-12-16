export const SAFE_USER_SELECT = Object.freeze({
  id: true,
  fullName: true,
  email: true,
  phone: true,
  dob: true,
  isActive: true,
  type: true,
  staff: {
    select: {
      position: true,
      isAdmin: true,
    },
  },
});

export const AUTH_USER_STATE_SELECT = Object.freeze({
  id: true,
  email: true,
  isActive: true,
  type: true,
  staff: {
    select: {
      position: true,
      isAdmin: true,
    },
  },
});

export class AuthDomainError extends Error {
  constructor(message, status = 400, code = "AUTH_ERROR") {
    super(message);
    this.name = "AuthDomainError";
    this.status = status;
    this.code = code;
  }
}

export async function loadCurrentAuthUser(client, userId) {
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  return client.user.findUnique({
    where: { id: userId },
    select: AUTH_USER_STATE_SELECT,
  });
}

export function canonicalUserRole(user) {
  if (user?.type === "CUSTOMER") return "USER";
  if (user?.type !== "STAFF" || !user.staff) return null;
  if (user.staff.isAdmin === true) return "ADMIN";

  return {
    MANAGER: "MANAGER",
    RECEPTION: "RECEPTIONIST",
    HOUSEKEEPING: "HOUSEKEEPING",
  }[user.staff.position] ?? null;
}

export function presentUser(user) {
  const roleName = canonicalUserRole(user);
  if (!roleName) throw new Error("INVALID_USER_ROLE_STATE");

  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phone: user.phone ?? null,
    dob: user.dob ? user.dob.toISOString().slice(0, 10) : null,
    roleName,
    active: user.isActive,
  };
}

export function parseDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }

  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
    ? null
    : date;
}

export const isEmail = (value = "") => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export const isPhone = (value = "") => /^[0-9]{10}$/.test(value);

export function parseOptionalDob(value, now = new Date()) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return { error: true };
  }
  const dob = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(dob.getTime()) || dob.toISOString().slice(0, 10) !== value) {
    return { error: true };
  }
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const birthday = new Date(
    Date.UTC(now.getUTCFullYear(), dob.getUTCMonth(), dob.getUTCDate()),
  );
  if (now < birthday) age -= 1;
  return age < 18 ? { error: true } : { value: dob };
}

function objectBody(body, message = "Invalid request body") {
  if (!body || Array.isArray(body) || typeof body !== "object") {
    throw new AuthDomainError(message);
  }
  return body;
}

export function parseRegisterBody(input) {
  const body = objectBody(input, "Full name must not be blank");
  const { fullName, email, password, phone, dob } = body;
  if (!fullName?.trim()) throw new AuthDomainError("Full name must not be blank");
  if (!email?.trim()) throw new AuthDomainError("Email must not be blank");
  if (!isEmail(email)) throw new AuthDomainError("Invalid email format");
  if (!password || password.length < 8)
    throw new AuthDomainError("Password must be at least 8 characters");
  if (!phone?.trim()) throw new AuthDomainError("Phone is required");
  if (!isPhone(phone)) throw new AuthDomainError("Phone must be 10 digits");
  const parsedDob = parseOptionalDob(dob);
  if (parsedDob?.error) throw new AuthDomainError("Your age must be at least 18");
  return {
    fullName: fullName.trim(), email, password, phone, dob: parsedDob?.value || null,
  };
}

export function parseLoginBody(input) {
  const body = input || {};
  if (typeof body.email !== "string" || !isEmail(body.email))
    throw new AuthDomainError("Valid email is required");
  if (typeof body.password !== "string" || !body.password)
    throw new AuthDomainError("Password is required");
  return { email: body.email, password: body.password };
}

export function parsePasswordResetRequestBody(input) {
  const { email, locale = "VI" } = input || {};
  if (typeof email !== "string" || !isEmail(email))
    throw new AuthDomainError("Email is required");
  return { email, locale: locale === "EN" ? "EN" : "VI" };
}

export function parsePasswordResetBody(input) {
  const { token, password, newPassword } = input || {};
  const nextPassword = password ?? newPassword;
  if (typeof token !== "string" || !token.trim() || !nextPassword?.trim())
    throw new AuthDomainError("Token and password are required");
  return { token: token.trim(), password: nextPassword };
}

export function parseChangePasswordBody(input) {
  const body = objectBody(input);
  if (Object.keys(body).some((key) => !["currentPassword", "newPassword"].includes(key)))
    throw new AuthDomainError("Unknown field");
  if (typeof body.currentPassword !== "string" || !body.currentPassword.trim())
    throw new AuthDomainError("Current password is required");
  if (typeof body.newPassword !== "string" || !body.newPassword.trim())
    throw new AuthDomainError("New password is required");
  if (body.newPassword.length < 8)
    throw new AuthDomainError("Password must be at least 8 characters");
  return { currentPassword: body.currentPassword, newPassword: body.newPassword };
}

export function parseProfileUpdateBody(input) {
  const body = objectBody(input);
  const allowed = ["fullName", "email", "phone", "dob"];
  const keys = Object.keys(body);
  if (!keys.length) throw new AuthDomainError("No profile fields supplied");
  if (keys.some((key) => !allowed.includes(key)))
    throw new AuthDomainError("Unknown or forbidden field");

  const data = {};
  if (Object.hasOwn(body, "fullName")) {
    if (typeof body.fullName !== "string" || !body.fullName.trim())
      throw new AuthDomainError("Full name must not be blank");
    data.fullName = body.fullName.trim();
  }
  if (Object.hasOwn(body, "email")) {
    if (typeof body.email !== "string" || !body.email.trim())
      throw new AuthDomainError("Email must not be blank");
    const email = body.email.trim();
    if (!isEmail(email)) throw new AuthDomainError("Invalid email format");
    data.email = email;
  }
  if (Object.hasOwn(body, "phone")) {
    if (typeof body.phone !== "string" || !isPhone(body.phone))
      throw new AuthDomainError("Phone must be 10 digits");
    data.phone = body.phone;
  }
  if (Object.hasOwn(body, "dob")) {
    const dob = parseDateOnly(body.dob);
    if (!dob) throw new AuthDomainError("Invalid date of birth");
    data.dob = dob;
  }
  return data;
}
