import {
  bearerSecurity, errorResponse, idParameter, jsonBody, protectedDescription, qParameter,
} from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const dateParameter = (name) => ({ name, in: "query", required: true,
  schema: { type: "string", format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } });
const errors = {
  400: errorResponse("Invalid schedule query"), 401: errorResponse("Unauthenticated"),
  403: errorResponse("Forbidden"), 500: errorResponse("Internal server error"),
};
const writeErrors = {
  400: errorResponse("Invalid request or ineligible Staff"), 401: errors[401], 403: errors[403],
  404: errorResponse("Staff, Shift, or assignment not found"),
  409: errorResponse("Exact Staff, Shift, and workDate assignment already exists"),
  500: errors[500],
};

export const shiftSchemas = {
  ShiftRequestCreate: { type: "object", required: ["type"], properties: {
    type: { type: "string", enum: ["REGISTER", "SWAP"] },
    shiftId: { type: "integer", minimum: 1, description: "REGISTER only" },
    workDate: { type: "string", format: "date", description: "REGISTER only" },
    assignmentId: { type: "integer", minimum: 1, description: "SWAP only: the requester's own assignment" },
    targetStaffId: { type: "integer", minimum: 1, description: "SWAP only: colleague with the same position" },
    targetAssignmentId: { type: "integer", minimum: 1, nullable: true, description: "SWAP only: exchange for this assignment of the colleague; omit to give the shift away" },
    note: { type: "string", maxLength: 255, nullable: true },
  } },
  ShiftRequestRespond: { type: "object", required: ["accept"], properties: { accept: { type: "boolean" } } },
  ShiftRequestReview: { type: "object", required: ["approve"], properties: { approve: { type: "boolean" }, note: { type: "string", maxLength: 255, nullable: true } } },
  ShiftDefinition: { type: "object", additionalProperties: false,
    required: ["id", "code", "name", "startTime", "endTime"], properties: {
      id: { type: "integer" }, code: { type: "string" }, name: { type: "string" },
      startTime: { type: "string", pattern: "^\\d{2}:\\d{2}:\\d{2}$", example: "06:00:00" },
      endTime: { type: "string", pattern: "^\\d{2}:\\d{2}:\\d{2}$", example: "14:00:00" },
    } },
  ShiftScheduleStaff: { type: "object", additionalProperties: false,
    required: ["id", "userId", "fullName", "phone", "email", "position"], properties: {
      id: { type: "integer", description: "Canonical Node Staff.id." }, userId: { type: "integer" },
      fullName: { type: "string" }, phone: { type: "string", nullable: true },
      email: { type: "string", format: "email" },
      position: { type: "string", enum: ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"] },
    } },
  ShiftAssignment: { type: "object", additionalProperties: false,
    required: ["id", "staffId", "workDate", "position", "shift"], properties: {
      id: { type: "integer" }, staffId: { type: "integer", description: "Node Staff.id." },
      workDate: { type: "string", format: "date" },
      position: { type: "string", enum: ["MANAGER", "RECEPTION", "HOUSEKEEPING"] },
      shift: ref("ShiftDefinition"),
    } },
  StaffSchedule: { type: "object", additionalProperties: false, required: ["staff", "assignments"],
    properties: { staff: ref("ShiftScheduleStaff"), assignments: { type: "array", items: ref("ShiftAssignment") } } },
  ShiftCreateRequest: { type: "object", required: ["workDate", "staffId", "shiftId"], additionalProperties: false,
    properties: {
      workDate: { type: "string", format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
      staffId: { type: "integer", minimum: 1, description: "Node Staff.id." },
      shiftId: { type: "integer", minimum: 1 },
    } },
  ShiftImportRowRequest: { type: "object", additionalProperties: false,
    properties: {
      rowNumber: { type: "integer", nullable: true }, email: { type: "string" }, workDate: { type: "string" }, shiftCode: { type: "string" },
      originalEmail: { type: "string" }, originalWorkDate: { type: "string" }, originalShiftCode: { type: "string" },
    } },
  ShiftImportRequest: { type: "object", additionalProperties: false, required: ["rows"],
    properties: { rows: { type: "array", maxItems: 5000, items: ref("ShiftImportRowRequest") } } },
  ShiftImportEmployee: { type: "object", additionalProperties: false,
    required: ["id", "userId", "fullName", "email", "phone", "roleName", "active"], properties: {
      id: { type: "integer", description: "Node Staff.id." }, userId: { type: "integer" }, fullName: { type: "string" },
      email: { type: "string", format: "email" }, phone: { type: "string", nullable: true },
      roleName: { type: "string", enum: ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"] }, active: { type: "boolean" },
    } },
  ShiftImportRow: { type: "object", additionalProperties: false,
    required: ["rowNumber", "email", "workDate", "shiftCode", "originalEmail", "originalWorkDate", "originalShiftCode", "employee", "shift", "status", "validationErrors"],
    properties: {
      rowNumber: { type: "integer", nullable: true }, email: { type: "string" }, workDate: { type: "string" }, shiftCode: { type: "string" },
      originalEmail: { type: "string" }, originalWorkDate: { type: "string" }, originalShiftCode: { type: "string" },
      employee: { nullable: true, allOf: [ref("ShiftImportEmployee")] }, shift: { nullable: true, allOf: [ref("ShiftDefinition")] },
      status: { type: "string", enum: ["VALID", "INVALID"] }, validationErrors: { type: "array", items: { type: "string", enum: ["EMPLOYEE_NOT_FOUND", "EMPLOYEE_INELIGIBLE", "SHIFT_NOT_FOUND", "INVALID_DATE", "DUPLICATE_ASSIGNMENT", "OVERLAPPING_SHIFT"] } },
    } },
  ShiftImportPreview: { type: "object", additionalProperties: false, required: ["summary", "dateRange", "rows"], properties: {
    summary: { type: "object", additionalProperties: false, required: ["totalRows", "validRows", "invalidRows"], properties: { totalRows: { type: "integer" }, validRows: { type: "integer" }, invalidRows: { type: "integer" } } },
    dateRange: { type: "object", additionalProperties: false, required: ["startDate", "endDate"], properties: { startDate: { type: "string", format: "date", nullable: true }, endDate: { type: "string", format: "date", nullable: true } } },
    rows: { type: "array", items: ref("ShiftImportRow") },
  } },
  ShiftImportResult: { type: "object", additionalProperties: false, required: ["imported"], properties: { imported: { type: "integer", minimum: 0 } } },
};

const globalParameters = [dateParameter("startDate"), dateParameter("endDate"),
  { name: "page", in: "query", schema: { type: "integer", minimum: 0, default: 0 } },
  { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
  qParameter("Case-insensitive staff name or email search."),
  { name: "position", in: "query", schema: { type: "string", enum: ["ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING", "USER"] } },
  { name: "sort", in: "query", schema: { type: "string", default: "name,asc", pattern: "^(name|email|position),(asc|desc)$" } },
];
const globalGet = () => ({ tags: ["Staff - Shifts"],
  security: bearerSecurity,
  description: protectedDescription("ADMIN or MANAGER role", "Zero-based paginated global staff schedule."),
  parameters: globalParameters, responses: { 200: { description: "Paginated staff schedule" }, ...errors } });
const definitionsGet = () => ({ tags: ["Staff - Shifts"],
  security: bearerSecurity,
  description: protectedDescription("SHIFT_READ", "Returns every Shift definition without pagination."),
  responses: { 200: { description: "Shift definitions" }, 401: errors[401], 403: errors[403], 500: errors[500] } });
const assignmentPost = () => ({ tags: ["Staff - Shifts"],
  security: bearerSecurity,
  description: protectedDescription("SHIFT_CREATE", "Creates one assignment. Position is derived by the server; exact duplicates and overlapping assignments are rejected."),
  requestBody: jsonBody("ShiftCreateRequest", { workDate: "2026-09-10", staffId: 1, shiftId: 1 }),
  responses: { 201: { description: "Shift assignment created" }, ...writeErrors } });
const assignmentDelete = (parameterName) => ({ tags: ["Staff - Shifts"],
  security: bearerSecurity,
  description: protectedDescription("SHIFT_DELETE", "Hard-deletes only the selected ShiftAssignment."),
  parameters: [idParameter(parameterName, "Staff shift assignment identifier.")],
  responses: { 200: { description: "Shift assignment deleted" }, ...writeErrors } });

export const shiftPaths = {
  "/api/staff/shifts": { get: globalGet(), post: assignmentPost() },
  "/api/staff/shifts/{assignmentId}": { delete: assignmentDelete("assignmentId") },
  "/api/staff/shifts/import/preview": { post: { tags: ["Staff - Shifts"], security: bearerSecurity,
    description: protectedDescription("SHIFT_CREATE", "Previews an XLSX file or revalidates normalized JSON rows without writing assignments."),
    requestBody: { required: true, content: {
      "multipart/form-data": { schema: { type: "object", additionalProperties: false, required: ["file"], properties: { file: { type: "string", format: "binary" } } } },
      "application/json": { schema: ref("ShiftImportRequest") },
    } }, responses: { 200: { description: "Validated import preview" }, ...writeErrors } } },
  "/api/staff/shifts/import/confirm": { post: { tags: ["Staff - Shifts"], security: bearerSecurity,
    description: protectedDescription("SHIFT_CREATE", "Revalidates all rows and atomically inserts the valid batch."),
    requestBody: jsonBody("ShiftImportRequest", { rows: [{ rowNumber: 2, email: "staff@example.com", workDate: "2026-09-05", shiftCode: "MORNING" }] }),
    responses: { 200: { description: "Atomic import result" }, ...writeErrors } } },
  "/api/staff/shifts/me": { get: { tags: ["Staff - Shifts"], security: bearerSecurity,
    description: protectedDescription("SHIFT_READ", "Unpaginated schedule for Staff resolved from the authenticated User."),
    parameters: [dateParameter("startDate"), dateParameter("endDate")],
    responses: { 200: { description: "Own staff schedule" }, 400: errors[400], 401: errors[401], 403: errors[403], 404: errorResponse("Staff not found"), 500: errors[500] } } },
  "/api/staff/shifts/definitions": { get: definitionsGet() },
  "/api/staff/shifts/requests/colleagues": { get: { tags: ["Staff - Shifts"], security: bearerSecurity,
    description: protectedDescription("SHIFT_READ", "Active colleagues with the same position and their assignments for the next 31 days, for building a SWAP request."),
    responses: { 200: { description: "Colleagues and their upcoming assignments" }, ...errors } } },
  "/api/staff/shifts/requests": {
    get: { tags: ["Staff - Shifts"], security: bearerSecurity,
      description: protectedDescription("SHIFT_READ", "Managers see every request; other staff see their own requests and swaps offered to them. Optional status filter."),
      parameters: [{ name: "status", in: "query", required: false, schema: { type: "string", enum: ["PENDING", "ACCEPTED", "APPROVED", "REJECTED", "CANCELLED"] } }],
      responses: { 200: { description: "Shift requests" }, ...errors } },
    post: { tags: ["Staff - Shifts"], security: bearerSecurity,
      description: protectedDescription("SHIFT_READ", "REGISTER asks for a shift on a future day; SWAP offers an own future assignment to a colleague, optionally in exchange for theirs."),
      requestBody: jsonBody("ShiftRequestCreate", { type: "REGISTER", shiftId: 1, workDate: "2027-01-10" }),
      responses: { 201: { description: "Created request" }, ...writeErrors } },
  },
  "/api/staff/shifts/requests/{requestId}/respond": { patch: { tags: ["Staff - Shifts"], security: bearerSecurity,
    description: protectedDescription("SHIFT_READ", "The colleague named in a SWAP accepts or declines it."),
    parameters: [{ ...idParameter("requestId", "Shift request identifier."), example: 1 }], requestBody: jsonBody("ShiftRequestRespond", { accept: true }),
    responses: { 200: { description: "Updated request" }, ...writeErrors } } },
  "/api/staff/shifts/requests/{requestId}/cancel": { patch: { tags: ["Staff - Shifts"], security: bearerSecurity,
    description: protectedDescription("SHIFT_READ", "The requester withdraws a pending or accepted request."),
    parameters: [{ ...idParameter("requestId", "Shift request identifier."), example: 1 }],
    responses: { 200: { description: "Cancelled request" }, ...writeErrors } } },
  "/api/staff/shifts/requests/{requestId}/review": { patch: { tags: ["Staff - Shifts"], security: bearerSecurity,
    description: protectedDescription("SHIFT_CREATE", "ADMIN or MANAGER approves or rejects. REGISTER is reviewed while PENDING, SWAP after the colleague accepted. Approval updates the schedule."),
    parameters: [{ ...idParameter("requestId", "Shift request identifier."), example: 1 }], requestBody: jsonBody("ShiftRequestReview", { approve: true }),
    responses: { 200: { description: "Reviewed request" }, ...writeErrors } } },
};
