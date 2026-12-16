import { AppError } from "../utils/app-error.js";
import { canonicalUserRole } from "./auth.contract.js";
import { parsePageLimitQuery } from "../utils/pagination.js";

export const EMPLOYEE_READ_SELECT = Object.freeze({
  id: true,
  fullName: true,
  email: true,
  phone: true,
  isActive: true,
  type: true,
  staff: {
    select: {
      position: true,
      isAdmin: true,
    },
  },
});

export const EMPLOYEE_ROLES = Object.freeze([
  "ADMIN",
  "MANAGER",
  "RECEPTIONIST",
  "HOUSEKEEPING",
  "USER",
]);
export const EMPLOYEE_WRITE_ROLES = Object.freeze([
  "ADMIN",
  "MANAGER",
  "RECEPTIONIST",
  "HOUSEKEEPING",
]);

export class EmployeeReadError extends AppError {
  constructor(message, status = 400) {
    super("EMPLOYEE_REQUEST_INVALID", message, status);
    this.name = "EmployeeReadError";
  }
}

export function parseEmployeeListQuery(query = {}) {
  const allowed = new Set(["page", "limit", "q", "role"]);
  if (Object.keys(query).some((key) => !allowed.has(key))) {
    throw new EmployeeReadError("Unsupported employee query parameter");
  }

  const { page, limit, skip } = parsePageLimitQuery(query, {
    defaultPage: 1,
    defaultLimit: 10,
    maxLimit: 100,
    createError: ({ field, reason }) => new EmployeeReadError(
      reason === "MAX_EXCEEDED"
        ? "limit must not exceed 100"
        : `${field} must be a positive integer`,
    ),
  });

  if (query.q !== undefined && typeof query.q !== "string") {
    throw new EmployeeReadError("q must be a string");
  }
  const q = query.q?.trim() ?? "";

  if (query.role !== undefined && typeof query.role !== "string") {
    throw new EmployeeReadError("role is invalid");
  }
  const role = query.role?.trim().toUpperCase() || null;
  if (role && !EMPLOYEE_ROLES.includes(role)) {
    throw new EmployeeReadError("role is invalid");
  }

  return { page, limit, skip, q, role };
}

const validStaffRole = {
  OR: [
    { isAdmin: true },
    {
      isAdmin: false,
      position: { in: ["MANAGER", "RECEPTION", "HOUSEKEEPING"] },
    },
  ],
};

export function employeeWhere({ q, role }) {
  const where = {
    type: "STAFF",
    staff: { is: validStaffRole },
  };

  // Java returns an empty Page before querying when USER is requested.
  if (role === "USER") return null;
  if (role === "ADMIN") where.staff = { is: { isAdmin: true } };
  if (role === "MANAGER") {
    where.staff = { is: { isAdmin: false, position: "MANAGER" } };
  }
  if (role === "RECEPTIONIST") {
    where.staff = { is: { isAdmin: false, position: "RECEPTION" } };
  }
  if (role === "HOUSEKEEPING") {
    where.staff = { is: { isAdmin: false, position: "HOUSEKEEPING" } };
  }

  // This deliberately mirrors Java: q applies only when role is absent.
  if (!role && q) {
    where.OR = [
      { fullName: { contains: q } },
      { email: { contains: q } },
      { phone: { contains: q } },
    ];
  }
  return where;
}

export function parseEmployeeUserId(value) {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new EmployeeReadError("Employee id must be a positive integer");
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id)) {
    throw new EmployeeReadError("Employee id must be a positive integer");
  }
  return id;
}

export function presentEmployee(user) {
  const roleName = canonicalUserRole(user);
  if (!roleName || roleName === "USER") {
    throw new EmployeeReadError("Employee not found", 404);
  }
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phone: user.phone ?? null,
    roleName,
    active: user.isActive,
  };
}

export function employeeRolePersistence(role) {
  const mapping = {
    ADMIN: { position: "MANAGER", isAdmin: true },
    MANAGER: { position: "MANAGER", isAdmin: false },
    RECEPTIONIST: { position: "RECEPTION", isAdmin: false },
    HOUSEKEEPING: { position: "HOUSEKEEPING", isAdmin: false },
  };
  return mapping[role] ? { ...mapping[role] } : null;
}

function objectBody(body) {
  if (!body || Array.isArray(body) || typeof body !== "object") {
    throw new EmployeeReadError("Invalid request body");
  }
  return body;
}

function rejectUnknown(body, allowed) {
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    throw new EmployeeReadError("Unknown or forbidden field");
  }
}

const requiredText = (value, field) => {
  if (typeof value !== "string" || !value.trim()) {
    throw new EmployeeReadError(`${field} is required`);
  }
  return value.trim();
};

const passwordText = (value) => {
  if (typeof value !== "string" || !value.trim()) {
    throw new EmployeeReadError("password is required");
  }
  return value;
};

const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

function employeeRole(value, required) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || !EMPLOYEE_WRITE_ROLES.includes(value)) {
    throw new EmployeeReadError("role is invalid");
  }
  return value;
}

export function parseEmployeeCreateBody(input) {
  const body = objectBody(input);
  rejectUnknown(body, ["fullName", "email", "phone", "role", "password"]);
  const fullName = requiredText(body.fullName, "fullName");
  const email = requiredText(body.email, "email");
  if (!validEmail(email)) throw new EmployeeReadError("email is invalid");
  const phone = requiredText(body.phone, "phone");
  if (!/^\d{10}$/.test(phone)) {
    throw new EmployeeReadError("Phone must be 10 digits");
  }
  const role = employeeRole(body.role, true);
  const password = passwordText(body.password);
  if (password.length < 8) {
    throw new EmployeeReadError("Password must be at least 8 characters");
  }
  return { fullName, email, phone, role, password };
}

export function parseEmployeeUpdateBody(input) {
  const body = objectBody(input);
  const allowed = ["fullName", "email", "phone", "role", "active"];
  rejectUnknown(body, allowed);
  if (!Object.keys(body).length) {
    throw new EmployeeReadError("No employee fields supplied");
  }
  const result = {};
  if (Object.hasOwn(body, "fullName")) {
    result.fullName = requiredText(body.fullName, "fullName");
  }
  if (Object.hasOwn(body, "email")) {
    result.email = requiredText(body.email, "email");
    if (!validEmail(result.email)) throw new EmployeeReadError("email is invalid");
  }
  if (Object.hasOwn(body, "phone")) {
    result.phone = requiredText(body.phone, "phone");
    if (!/^\d{10}$/.test(result.phone)) {
      throw new EmployeeReadError("Phone must be 10 digits");
    }
  }
  if (Object.hasOwn(body, "role")) result.role = employeeRole(body.role, false);
  if (Object.hasOwn(body, "active")) {
    if (typeof body.active !== "boolean") {
      throw new EmployeeReadError("active must be a boolean");
    }
    result.active = body.active;
  }
  return result;
}

export function parseEmployeePasswordBody(input) {
  const body = objectBody(input);
  rejectUnknown(body, ["password"]);
  const password = passwordText(body.password);
  if (password.length < 8) {
    throw new EmployeeReadError("Password must be at least 8 characters");
  }
  return { password };
}
