import { canonicalUserRole } from "../validators/auth.validator.js";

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
