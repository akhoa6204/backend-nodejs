import { canonicalUserRole } from "../validators/auth.validator.js";
import { EmployeeReadError } from "../validators/employee.validator.js";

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
