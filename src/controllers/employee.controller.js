import { presentEmployee } from "../presenters/employee.presenter.js";
import {
  parseEmployeeCreateBody,
  parseEmployeeListQuery,
  parseEmployeePasswordBody,
  parseEmployeeUpdateBody,
  parseEmployeeUserId,
} from "../validators/employee.validator.js";
import {
  changeEmployeePassword,
  createEmployee,
  getEmployee,
  listEmployees,
  mapEmployeeWriteError,
  updateEmployee,
} from "../services/employee.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

const writeOptions = { mapError: mapEmployeeWriteError };

export const list = asyncHandler(async function list(req, res) {
  const { items, pagination } = await listEmployees(parseEmployeeListQuery(req.query));
  return success(res, items, "OK", 200, pagination);
});

export const getById = asyncHandler(async function getById(req, res) {
  return success(res, await getEmployee(parseEmployeeUserId(req.params.id)), "OK", 200);
});

export const update = asyncHandler(async function update(req, res) {
  const id = parseEmployeeUserId(req.params.id);
  const updated = await updateEmployee(id, parseEmployeeUpdateBody(req.body));
  return success(res, presentEmployee(updated), "OK", 200);
}, writeOptions);

export const changePassword = asyncHandler(async function changePassword(req, res) {
  const id = parseEmployeeUserId(req.params.id);
  const { password } = parseEmployeePasswordBody(req.body);
  await changeEmployeePassword(id, password);
  return success(res, null, "Password updated successfully", 200);
}, {
  mapError: (error) => (error?.code === "P2025"
    ? { status: 404, message: "Employee not found" }
    : { status: 500, message: "Internal server error" }),
});

export const create = asyncHandler(async function create(req, res) {
  const employee = await createEmployee(parseEmployeeCreateBody(req.body));
  return success(res, presentEmployee(employee), "Employee created successfully", 201);
}, {
  mapError: (error) => (error?.code === "P2002"
    ? { status: 409, message: "Email already exists" }
    : { status: 500, message: "Internal server error" }),
});
