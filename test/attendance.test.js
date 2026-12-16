import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { attendanceRouter } from "../src/routes/attendance.routes.js";
import {
  attendanceState,
  checkIn,
  checkOut,
  correctAttendance,
  exportAttendanceXlsx,
  getAttendanceDay,
  getMyAttendance,
  shiftWindow,
} from "../src/services/attendance.service.js";

const time = (hm) => new Date(`1970-01-01T${hm}:00.000Z`);
const at = (iso) => new Date(`${iso}+07:00`);
const MORNING = { id: 1, code: "S", name: "Ca sáng", startTime: time("06:00"), endTime: time("14:00") };
const NIGHT = { id: 3, code: "D", name: "Ca đêm", startTime: time("22:00"), endTime: time("06:00") };
const staff = (id, name, userId = id * 10) => ({ id, position: "RECEPTION", isAdmin: false, user: { id: userId, fullName: name } });
const assignment = (id, staffRow, shift, workDate, attendance = null) => ({ id, staffId: staffRow.id, staff: staffRow, shift, workDate: new Date(`${workDate}T00:00:00.000Z`), attendance });

function fakeClient(assignments, staffRows) {
  const writes = [];
  return {
    writes,
    staffShiftAssignment: {
      findMany: async ({ where }) => assignments.filter((a) => {
        const key = a.workDate.toISOString().slice(0, 10);
        if (where.workDate.in) return where.workDate.in.some((d) => d.toISOString().slice(0, 10) === key);
        const ok = a.workDate >= where.workDate.gte && a.workDate < where.workDate.lt;
        return ok && (!where.attendance || a.attendance);
      }),
      findUnique: async ({ where }) => assignments.find((a) => a.id === where.id) ?? null,
    },
    staff: { findUnique: async ({ where }) => staffRows.find((s) => s.user.id === where.userId) ?? null },
    attendance: {
      upsert: async ({ where, create, update }) => {
        const row = assignments.find((a) => a.id === where.assignmentId);
        row.attendance = row.attendance ? { ...row.attendance, ...update } : { ...create };
        writes.push(["upsert", where.assignmentId]);
        return row.attendance;
      },
      update: async ({ where, data }) => {
        const row = assignments.find((a) => a.id === where.assignmentId);
        row.attendance = { ...row.attendance, ...data };
        writes.push(["update", where.assignmentId]);
        return row.attendance;
      },
    },
  };
}

test("night shifts end the next morning in hotel time", () => {
  const w = shiftWindow(assignment(1, staff(1, "A"), NIGHT, "2026-12-13"));
  assert.equal(w.startAt.toISOString(), "2026-12-13T15:00:00.000Z");
  assert.equal(w.endAt.toISOString(), "2026-12-13T23:00:00.000Z");
});

test("status and paid hours follow the mockup examples", () => {
  const a = assignment(1, staff(1, "A"), MORNING, "2026-12-14");
  const now = at("2026-12-14T10:00:00");
  assert.deepEqual(
    (({ status, hours, lateMinutes }) => ({ status, hours, lateMinutes }))(attendanceState(a, { checkInAt: at("2026-12-14T06:02:00") }, now)),
    { status: "ON_TIME", hours: 7.97, lateMinutes: 0 },
  );
  const late = attendanceState(a, { checkInAt: at("2026-12-14T06:15:00") }, now);
  assert.equal(late.status, "LATE");
  assert.equal(late.lateMinutes, 15);
  assert.equal(late.hours, 7.75);
  assert.equal(attendanceState(a, null, now).status, "MISSING");
  assert.equal(attendanceState(a, null, at("2026-12-14T05:00:00")).status, "UPCOMING");
  assert.equal(attendanceState(a, null, at("2026-12-14T15:00:00")).status, "ABSENT");
  const night = assignment(2, staff(2, "B"), NIGHT, "2026-12-13");
  const full = attendanceState(night, { checkInAt: at("2026-12-13T21:55:00"), checkOutAt: at("2026-12-14T06:04:00") }, now);
  assert.equal(full.status, "COMPLETE");
  assert.equal(full.hours, 8);
  const early = attendanceState(a, { checkInAt: at("2026-12-14T06:00:00"), checkOutAt: at("2026-12-14T12:00:00") }, now);
  assert.equal(early.status, "LEFT_EARLY");
  assert.equal(early.hours, 6);
});

test("day board includes last night's shift and counts late and missing", async () => {
  const mai = staff(1, "Trần Thị Mai"); const hoa = staff(2, "Phạm Hoa"); const minh = staff(3, "Minh"); const long = staff(4, "Ngô Đức Long"); const old = staff(5, "Cũ");
  const rows = [
    assignment(1, mai, MORNING, "2026-12-14", { checkInAt: at("2026-12-14T06:02:00") }),
    assignment(2, hoa, MORNING, "2026-12-14", { checkInAt: at("2026-12-14T06:15:00") }),
    assignment(3, minh, MORNING, "2026-12-14"),
    assignment(4, long, NIGHT, "2026-12-13", { checkInAt: at("2026-12-13T21:55:00"), checkOutAt: at("2026-12-14T06:04:00") }),
    assignment(5, old, MORNING, "2026-12-13", { checkInAt: at("2026-12-13T06:00:00"), checkOutAt: at("2026-12-13T14:00:00") }),
  ];
  const board = await getAttendanceDay({ date: "2026-12-14" }, { client: fakeClient(rows, []), now: at("2026-12-14T10:00:00") });
  assert.deepEqual(board.rows.map((r) => r.staff.fullName), ["Ngô Đức Long", "Minh", "Phạm Hoa", "Trần Thị Mai"]);
  assert.deepEqual(board.summary, { onShift: 2, late: 1, missing: 1, monthHours: 8 + 8 + 8 + 3.97 + 3.75 });
  await assert.rejects(getAttendanceDay({ date: "14/12" }, { client: fakeClient([], []) }), /YYYY-MM-DD/);
});

test("staff clock in from an hour before the shift and clock out once", async () => {
  const mai = staff(1, "Mai", 10);
  const rows = [assignment(1, mai, MORNING, "2026-12-14")];
  const client = fakeClient(rows, [mai]);
  await assert.rejects(checkIn(10, { client, now: at("2026-12-14T04:30:00") }), /No shift/);
  const after = await checkIn(10, { client, now: at("2026-12-14T05:58:00") });
  assert.equal(after.canCheckOut, 1);
  assert.equal(after.rows[0].status, "ON_TIME");
  await assert.rejects(checkIn(10, { client, now: at("2026-12-14T06:10:00") }), /already/);
  const out = await checkOut(10, { client, now: at("2026-12-14T14:01:00") });
  assert.equal(out.rows[0].status, "COMPLETE");
  assert.equal(out.rows[0].hours, 8);
  await assert.rejects(checkOut(10, { client, now: at("2026-12-14T14:05:00") }), /not clocked in/);
  await assert.rejects(getMyAttendance(99, { client }), /Only staff/);
});

test("manager corrections need a note and sane times", async () => {
  const minh = staff(3, "Minh");
  const rows = [assignment(3, minh, MORNING, "2026-12-14")];
  const client = fakeClient(rows, []);
  const now = at("2026-12-14T10:00:00");
  await assert.rejects(correctAttendance(3, { checkInAt: "2026-12-14T06:05:00+07:00" }, { client, now }), /note/);
  await assert.rejects(correctAttendance(3, { checkOutAt: "2026-12-14T09:00:00+07:00", note: "x" }, { client, now }), /needs a checkInAt/);
  await assert.rejects(correctAttendance(3, { checkInAt: "2026-12-14T11:00:00+07:00", note: "x" }, { client, now }), /future/);
  await assert.rejects(correctAttendance(9, { note: "x" }, { client, now }), /not found/);
  const row = await correctAttendance(3, { checkInAt: "2026-12-14T06:05:00+07:00", note: "Quên chấm công" }, { client, now, editorId: 7 });
  assert.equal(row.status, "ON_TIME");
  assert.equal(row.edited, true);
  assert.equal(row.note, "Quên chấm công");
});

test("monthly export has a detail and a summary sheet", async () => {
  const mai = staff(1, "Mai");
  const rows = [
    assignment(1, mai, MORNING, "2026-12-01", { checkInAt: at("2026-12-01T06:00:00"), checkOutAt: at("2026-12-01T14:00:00") }),
    assignment(2, mai, MORNING, "2026-12-02", { checkInAt: at("2026-12-02T06:20:00"), checkOutAt: at("2026-12-02T14:00:00") }),
    assignment(3, mai, MORNING, "2026-12-03"),
  ];
  const { month, buffer } = await exportAttendanceXlsx({ month: "2026-12" }, { client: fakeClient(rows, []), now: at("2026-12-14T10:00:00") });
  assert.equal(month, "2026-12");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);
  assert.equal(book.getWorksheet("Chi tiết").rowCount, 4);
  const total = book.getWorksheet("Tổng hợp").getRow(2).values.slice(1);
  assert.deepEqual(total, ["Mai", "RECEPTIONIST", 3, 2, 15.67, 1, 1]);
  await assert.rejects(exportAttendanceXlsx({ month: "12/2026" }, { client: fakeClient([], []) }), /YYYY-MM/);
});

test("routes", () => {
  assert.deepEqual(attendanceRouter.stack.map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`), ["get /", "get /export", "get /me", "post /check-in", "post /check-out", "patch /:assignmentId"]);
});
