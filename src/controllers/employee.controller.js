import { prisma } from "../config/prisma.js";
import { buildOffsetMeta } from "../utils/pagination.js";
import { bad, success } from "../utils/response.js";
import {
  EMPLOYEE_READ_SELECT,
  EmployeeReadError,
  employeeWhere,
  parseEmployeeCreateBody,
  parseEmployeeListQuery,
  parseEmployeePasswordBody,
  parseEmployeeUserId,
  parseEmployeeUpdateBody,
  presentEmployee,
} from "../contracts/employee.contract.js";
import {
  changeEmployeePassword,
  createEmployee,
  updateEmployee,
} from "../services/employee.service.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({
  module: "EmployeeController",
});

export async function list(req, res) {
  try {
    const { page, limit, skip, q, role } = parseEmployeeListQuery(req.query);
    const where = employeeWhere({ q, role });

    if (!where) {
      return success(
        res,
        [],
        "OK",
        200,
        buildOffsetMeta({ page, limit, total: 0 }),
      );
    }

    const [employees, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: EMPLOYEE_READ_SELECT,
        skip,
        take: limit,
        orderBy: {
          id: "desc",
        },
      }),

      prisma.user.count({
        where,
      }),
    ]);

    return success(
      res,
      employees.map(presentEmployee),
      "OK",
      200,
      buildOffsetMeta({ page, limit, total }),
    );
  } catch (error) {
    if (error instanceof EmployeeReadError) {
      return bad(res, error.message, error.status);
    }
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        page: req.query?.page,
        limit: req.query?.limit,
        role: req.query?.role,
      },
      "List employees failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function getById(req, res) {
  try {
    const id = parseEmployeeUserId(req.params.id);

    const employee = await prisma.user.findFirst({
      where: {
        id,
        type: "STAFF",
        staff: { is: { OR: [
          { isAdmin: true },
          { isAdmin: false, position: { in: ["MANAGER", "RECEPTION", "HOUSEKEEPING"] } },
        ] } },
      },
      select: EMPLOYEE_READ_SELECT,
    });

    if (!employee) {
      return bad(res, "Employee not found", 404);
    }

    return success(res, presentEmployee(employee), "OK", 200);
  } catch (error) {
    if (error instanceof EmployeeReadError) {
      return bad(res, error.message, error.status);
    }
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        employeeId: req.params?.id,
      },
      "Get employee failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function update(req, res) {
  try {
    const id = parseEmployeeUserId(req.params.id);
    const input = parseEmployeeUpdateBody(req.body);
    const updated = await updateEmployee(id, input);

    return success(res, presentEmployee(updated), "OK", 200);
  } catch (error) {
    if (error instanceof EmployeeReadError) {
      return bad(res, error.message, error.status);
    }
    if (error?.code === "P2002") return bad(res, "Email already exists", 409);
    if (error?.code === "P2025") return bad(res, "Employee not found", 404);
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        employeeId: req.params?.id,
      },
      "Update employee failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function changePassword(req, res) {
  try {
    const id = parseEmployeeUserId(req.params.id);
    const { password } = parseEmployeePasswordBody(req.body);

    await changeEmployeePassword(id, password);

    return success(res, null, "Password updated successfully", 200);
  } catch (error) {
    if (error instanceof EmployeeReadError) {
      return bad(res, error.message, error.status);
    }
    if (error?.code === "P2025") return bad(res, "Employee not found", 404);
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        employeeId: req.params?.id,
      },
      "Change employee password failed",
    );

    return bad(res, "Internal server error", 500);
  }
}

export async function create(req, res) {
  try {
    const input = parseEmployeeCreateBody(req.body);
    const employee = await createEmployee(input);

    return success(res, presentEmployee(employee), "Employee created successfully", 201);
  } catch (error) {
    if (error instanceof EmployeeReadError) {
      return bad(res, error.message, error.status);
    }
    if (error?.code === "P2002") return bad(res, "Email already exists", 409);
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        role: req.body?.role,
      },
      "Create employee failed",
    );

    return bad(res, "Internal server error", 500);
  }
}
