import { bearerSecurity, errorResponse, idParameter, jsonBody, responses } from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const errors = (entries) => Object.fromEntries(entries.map(([status, description]) => [status, errorResponse(description)]));
const auth = [[401, "Unauthenticated"], [403, "Role not allowed"], [500, "Internal server error"]];
const tag = ["Staff - Attendance"];
const status = { type: "string", enum: ["UPCOMING", "MISSING", "ABSENT", "ON_TIME", "LATE", "COMPLETE", "LEFT_EARLY"], description: "UPCOMING: not started; MISSING: started, no clock-in; ABSENT: ended, no clock-in; ON_TIME/LATE: clocked in (LATE also after clock-out); COMPLETE: full shift; LEFT_EARLY: clocked out more than 5 minutes early." };
const instant = { type: "string", format: "date-time", nullable: true };

export const attendanceSchemas = {
  AttendanceRow: {
    type: "object",
    properties: {
      assignmentId: { type: "integer" }, workDate: { type: "string", format: "date" },
      staff: { type: "object", properties: { id: { type: "integer" }, userId: { type: "integer" }, fullName: { type: "string" }, position: { type: "string" } } },
      shift: { type: "object", properties: { id: { type: "integer" }, code: { type: "string" }, name: { type: "string" }, startTime: { type: "string" }, endTime: { type: "string" } } },
      startAt: { type: "string", format: "date-time" }, endAt: { type: "string", format: "date-time" }, checkInAt: instant, checkOutAt: instant,
      lateMinutes: { type: "integer", description: "0 within the 5-minute grace." }, status, onShift: { type: "boolean" },
      hours: { type: "number", nullable: true, description: "Paid hours: later of clock-in and start to earlier of clock-out (or end) and end." },
      note: { type: "string", nullable: true }, edited: { type: "boolean" },
    },
  },
  AttendanceCorrection: {
    type: "object", required: ["note"],
    properties: { checkInAt: instant, checkOutAt: instant, note: { type: "string", maxLength: 255 } },
  },
  MyAttendance: {
    type: "object",
    properties: { date: { type: "string", format: "date" }, rows: { type: "array", items: ref("AttendanceRow") }, canCheckIn: { type: "integer", nullable: true, description: "Assignment to clock in to now (from 60 minutes before start)." }, canCheckOut: { type: "integer", nullable: true } },
  },
};

export const attendancePaths = {
  "/api/staff/attendance": {
    get: {
      tags: tag, security: bearerSecurity, description: "ADMIN or MANAGER. Shifts of a day (and last night's shifts running past midnight) with clock times and counts.",
      parameters: [{ name: "date", in: "query", schema: { type: "string", format: "date" } }],
      responses: { 200: responses({ data: { type: "object", properties: { date: { type: "string", format: "date" }, summary: { type: "object", properties: { onShift: { type: "integer" }, late: { type: "integer" }, missing: { type: "integer" }, monthHours: { type: "number" } } }, rows: { type: "array", items: ref("AttendanceRow") } } } })[200], ...errors([[400, "Invalid date"], ...auth]) },
    },
  },
  "/api/staff/attendance/export": {
    get: {
      tags: tag, security: bearerSecurity, description: "ADMIN or MANAGER. Monthly timesheet as an Excel file with a detail and a summary sheet.",
      parameters: [{ name: "month", in: "query", schema: { type: "string", example: "2026-12" } }],
      responses: { 200: { description: "Excel file", content: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } } }, ...errors([[400, "Invalid month"], ...auth]) },
    },
  },
  "/api/staff/attendance/me": {
    get: { tags: tag, security: bearerSecurity, description: "Any staff. The signed-in person's shifts today and whether they can clock in or out.", responses: { 200: responses({ data: ref("MyAttendance") })[200], ...errors([[403, "Not a staff account"], ...auth]) } },
  },
  "/api/staff/attendance/check-in": {
    post: { tags: tag, security: bearerSecurity, description: "Any staff. Clock in to the current shift.", responses: { 200: responses({ data: ref("MyAttendance") })[200], ...errors([[409, "No shift now or already clocked in"], ...auth]) } },
  },
  "/api/staff/attendance/check-out": {
    post: { tags: tag, security: bearerSecurity, description: "Any staff. Clock out of the open shift.", responses: { 200: responses({ data: ref("MyAttendance") })[200], ...errors([[409, "Not clocked in"], ...auth]) } },
  },
  "/api/staff/attendance/{assignmentId}": {
    patch: {
      tags: tag, security: bearerSecurity, description: "ADMIN or MANAGER. Correct clock times; a note is required.",
      parameters: [idParameter("assignmentId", "Shift assignment identifier.")],
      requestBody: jsonBody("AttendanceCorrection", { checkInAt: "2026-12-14T06:02:00+07:00", checkOutAt: null, note: "Quên chấm công, quản lý xác nhận" }),
      responses: { 200: responses({ data: ref("AttendanceRow") })[200], ...errors([[400, "Invalid times or missing note"], [404, "Assignment not found"], ...auth]) },
    },
  },
};
