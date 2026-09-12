import { bearerSecurity, errorResponse, idParameter, jsonBody, limitParameter, pageParameter, protectedDescription, qParameter, responses, topLevelPaginatedResponse } from "./common.docs.js";
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const id = idParameter("id", "Employee User identifier.");
export const employeeSchemas = {
  EmployeeShort: { type: "object", additionalProperties: false, required: ["id", "fullName", "email", "phone", "roleName", "active"], properties: { id: { type: "integer", minimum: 1 }, fullName: { type: "string" }, email: { type: "string", format: "email" }, phone: { type: "string", nullable: true }, roleName: { type: "string", enum: ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"] }, active: { type: "boolean" } } },
  EmployeeRole: { type: "string", enum: ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"] },
  EmployeeCreateRequest: { type: "object", additionalProperties: false, required: ["fullName", "phone", "email", "role", "password"], properties: { fullName: { type: "string", minLength: 1 }, phone: { type: "string", pattern: "^[0-9]{10}$" }, email: { type: "string", format: "email" }, role: ref("EmployeeRole"), password: { type: "string", format: "password", minLength: 8 } } },
  EmployeePatchRequest: { type: "object", additionalProperties: false, minProperties: 1, properties: { fullName: { type: "string", minLength: 1 }, phone: { type: "string", pattern: "^[0-9]{10}$" }, email: { type: "string", format: "email" }, role: ref("EmployeeRole"), active: { type: "boolean" } } },
  EmployeeResetPasswordRequest: { type: "object", required: ["password"], additionalProperties: false, properties: { password: { type: "string", format: "password", minLength: 8 } } },
};
const roleParameter = { name: "role", in: "query", required: false, description: "Canonical Java role. USER is accepted and returns an empty employee page. When role is supplied Java semantics ignore q.", schema: { type: "string", enum: ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING", "USER"] } };
const employeeListOperation = () => ({
  tags: ["Staff - Employees"], security: bearerSecurity,
  description: protectedDescription("USER_READ", "Lists staff employees. Search covers full name, email, and phone when role is absent; results use stable User ID descending order."),
  parameters: [pageParameter, limitParameter(10), qParameter("Case-insensitive contains search over full name, email, or phone; ignored when role is supplied."), roleParameter],
  responses: { 200: topLevelPaginatedResponse(ref("EmployeeShort")), 400: errorResponse("Invalid query"), 401: errorResponse("Unauthenticated"), 403: errorResponse("Forbidden"), 500: errorResponse("Internal server error") },
});
const employeeDetailOperation = () => ({
  tags: ["Staff - Employees"], security: bearerSecurity,
  description: protectedDescription("USER_READ", "Reads an employee by User ID."), parameters: [id],
  responses: responses({ data: ref("EmployeeShort"), errors: [400, 401, 403, 404, 500] }),
});
const employeeCreateOperation = () => ({
  tags: ["Staff - Employees"], security: bearerSecurity,
  description: protectedDescription("USER_CREATE", "Atomically creates an active User and Staff using an explicit initial password."),
  requestBody: jsonBody("EmployeeCreateRequest", { fullName: "Staff Member", phone: "0900000000", email: "staff@example.com", role: "RECEPTIONIST", password: "initial-password" }),
  responses: responses({ success: 201, data: ref("EmployeeShort"), errors: [400, 401, 403, 409, 500] }),
});
const employeePatchOperation = () => ({
  tags: ["Staff - Employees"], security: bearerSecurity,
  description: protectedDescription("USER_UPDATE", "Atomically updates employee User and canonical role state."), parameters: [id],
  requestBody: jsonBody("EmployeePatchRequest", { role: "MANAGER", active: true }),
  responses: responses({ data: ref("EmployeeShort"), errors: [400, 401, 403, 404, 409, 500] }),
});
const employeePasswordOperation = () => ({
  tags: ["Staff - Employees"], security: bearerSecurity,
  description: protectedDescription("USER_UPDATE", "Administratively replaces an employee password without requiring the current password."), parameters: [id],
  requestBody: jsonBody("EmployeeResetPasswordRequest", { password: "replacement-password" }),
  responses: responses({ errors: [400, 401, 403, 404, 500] }),
});
export const employeePaths = {
  "/api/staff/employees": { get: employeeListOperation(), post: employeeCreateOperation() },
  "/api/staff/employees/{id}": { get: employeeDetailOperation(), patch: employeePatchOperation() },
  "/api/staff/employees/{id}/password": { patch: employeePasswordOperation() },
};
