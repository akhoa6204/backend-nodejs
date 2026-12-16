import bcrypt from "bcryptjs";

import { prisma } from "../config/prisma.js";
import {
  EMPLOYEE_READ_SELECT,
  EmployeeReadError,
  employeeRolePersistence,
} from "../contracts/employee.contract.js";

const employeeIdentityWhere = (id) => ({
  id,
  type: "STAFF",
  staff: { is: { OR: [
    { isAdmin: true },
    { isAdmin: false, position: { in: ["MANAGER", "RECEPTION", "HOUSEKEEPING"] } },
  ] } },
});

export async function updateEmployee(id, input, db = prisma) {
  const employee = await db.user.findFirst({
    where: employeeIdentityWhere(id),
    select: EMPLOYEE_READ_SELECT,
  });
  if (!employee) throw new EmployeeReadError("Employee not found", 404);

  if (input.email && input.email !== employee.email) {
    const owner = await db.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (owner && owner.id !== id) {
      throw new EmployeeReadError("Email already exists", 409);
    }
  }

  return db.user.update({
    where: { id },
    data: {
      ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
      ...(input.phone !== undefined ? { phone: input.phone } : {}),
      ...(input.email !== undefined ? { email: input.email } : {}),
      ...(input.role ? { staff: { update: employeeRolePersistence(input.role) } } : {}),
      ...(input.active !== undefined ? { isActive: input.active } : {}),
    },
    select: EMPLOYEE_READ_SELECT,
  });
}

export async function changeEmployeePassword(id, password, db = prisma) {
  const employee = await db.user.findFirst({
    where: employeeIdentityWhere(id),
    select: { id: true },
  });
  if (!employee) throw new EmployeeReadError("Employee not found", 404);

  const passwordHash = await bcrypt.hash(password, 10);
  await db.user.update({ where: { id }, data: { passwordHash } });
}

export async function createEmployee(input, db = prisma) {
  const role = employeeRolePersistence(input.role);
  const existed = await db.user.findUnique({
    where: { email: input.email },
    select: { id: true },
  });
  if (existed) throw new EmployeeReadError("Email already exists", 409);

  return db.$transaction(async (tx) => {
    const passwordHash = await bcrypt.hash(input.password, 10);
    const user = await tx.user.create({
      data: {
        fullName: input.fullName,
        phone: input.phone,
        email: input.email,
        type: "STAFF",
        passwordHash,
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        isActive: true,
        type: true,
      },
    });
    const staff = await tx.staff.create({
      data: { userId: user.id, ...role },
      select: { position: true, isAdmin: true },
    });
    return { ...user, staff };
  });
}
