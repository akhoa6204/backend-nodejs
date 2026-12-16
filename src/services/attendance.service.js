import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import ExcelJS from "exceljs";
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { canonicalStaffPosition } from "../constants/shift.constants.js";
import { formatShiftDate, formatShiftTime } from "../presenters/shift.presenter.js";

dayjs.extend(utc);
dayjs.extend(timezone);

const TZ = "Asia/Ho_Chi_Minh";
/** Minutes after the shift start that still count as on time. */
export const LATE_GRACE_MINUTES = 5;
/** Staff may clock in this many minutes before the shift starts. */
export const EARLY_CHECK_IN_MINUTES = 60;
/** Leaving this many minutes before the end counts as leaving early. */
export const EARLY_LEAVE_GRACE_MINUTES = 5;

const invalid = (message) => new AppError("INVALID_ATTENDANCE", message, 400);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

const minutesOf = (time) => time.getUTCHours() * 60 + time.getUTCMinutes();

/** Planned start and end of an assignment as real instants; night shifts end the next day. */
export function shiftWindow(assignment) {
  const day = formatShiftDate(assignment.workDate);
  const start = minutesOf(assignment.shift.startTime);
  let end = minutesOf(assignment.shift.endTime);
  if (end <= start) end += 24 * 60;
  const base = dayjs.tz(day, TZ).startOf("day");
  return { startAt: base.add(start, "minute").toDate(), endAt: base.add(end, "minute").toDate() };
}

const diffMinutes = (a, b) => Math.round((a.getTime() - b.getTime()) / 60000);

/**
 * Status and paid hours of one assignment at `now`.
 * Hours count from the later of clock-in and shift start to the earlier of
 * clock-out (or the shift end while still on shift) and shift end.
 */
export function attendanceState(assignment, attendance, now = new Date()) {
  const { startAt, endAt } = shiftWindow(assignment);
  const checkInAt = attendance?.checkInAt ?? null;
  const checkOutAt = attendance?.checkOutAt ?? null;
  const lateMinutes = checkInAt ? Math.max(0, diffMinutes(checkInAt, startAt)) : 0;
  const late = lateMinutes > LATE_GRACE_MINUTES;

  let status;
  if (!checkInAt) status = now < startAt ? "UPCOMING" : now < endAt ? "MISSING" : "ABSENT";
  else if (!checkOutAt) status = late ? "LATE" : "ON_TIME";
  else if (diffMinutes(endAt, checkOutAt) > EARLY_LEAVE_GRACE_MINUTES) status = "LEFT_EARLY";
  else status = late ? "LATE" : "COMPLETE";

  let workedMinutes = null;
  if (checkInAt) {
    const from = checkInAt > startAt ? checkInAt : startAt;
    const until = checkOutAt ? (checkOutAt < endAt ? checkOutAt : endAt) : endAt;
    workedMinutes = Math.max(0, diffMinutes(until, from));
  }
  const onShift = Boolean(checkInAt && !checkOutAt);
  return { startAt, endAt, checkInAt, checkOutAt, lateMinutes: late ? lateMinutes : 0, status, onShift, hours: workedMinutes === null ? null : Math.round((workedMinutes / 60) * 100) / 100 };
}

const include = { shift: true, attendance: true, staff: { include: { user: { select: { id: true, fullName: true } } } } };

const presentRow = (assignment, now) => {
  const state = attendanceState(assignment, assignment.attendance, now);
  return {
    assignmentId: assignment.id,
    workDate: formatShiftDate(assignment.workDate),
    staff: { id: assignment.staff.id, userId: assignment.staff.user.id, fullName: assignment.staff.user.fullName, position: canonicalStaffPosition(assignment.staff) },
    shift: { id: assignment.shift.id, code: assignment.shift.code, name: assignment.shift.name, startTime: formatShiftTime(assignment.shift.startTime), endTime: formatShiftTime(assignment.shift.endTime) },
    ...state,
    note: assignment.attendance?.note ?? null,
    edited: Boolean(assignment.attendance?.editedById),
  };
};

const dateOnly = (value) => new Date(`${value}T00:00:00.000Z`);
const todayKey = (now) => dayjs(now).tz(TZ).format("YYYY-MM-DD");

/** Shifts that touch a day: that day's shifts and last night's shifts that run past midnight. */
async function assignmentsForDay(client, day) {
  const prev = dayjs(day).subtract(1, "day").format("YYYY-MM-DD");
  const rows = await client.staffShiftAssignment.findMany({ where: { workDate: { in: [dateOnly(prev), dateOnly(day)] } }, include });
  const dayStart = dayjs.tz(day, TZ).startOf("day").toDate();
  return rows.filter((row) => formatShiftDate(row.workDate) === day || shiftWindow(row).endAt > dayStart);
}

async function monthHours(client, month, now) {
  const start = dayjs.tz(`${month}-01`, TZ).startOf("month");
  const rows = await client.staffShiftAssignment.findMany({
    where: { workDate: { gte: dateOnly(start.format("YYYY-MM-DD")), lt: dateOnly(start.add(1, "month").format("YYYY-MM-DD")) }, attendance: { isNot: null } },
    include: { shift: true, attendance: true },
  });
  return Math.round(rows.reduce((sum, row) => sum + (attendanceState(row, row.attendance, now).hours ?? 0), 0) * 100) / 100;
}

/** Attendance board for one day with the counts shown above it. */
export async function getAttendanceDay(query = {}, { client = prisma, now = new Date() } = {}) {
  const date = query.date ?? todayKey(now);
  if (typeof date !== "string" || !DATE.test(date)) throw invalid("date must be YYYY-MM-DD");
  const rows = (await assignmentsForDay(client, date)).map((row) => presentRow(row, now));
  rows.sort((a, b) => a.startAt - b.startAt || a.staff.fullName.localeCompare(b.staff.fullName, "vi"));
  return {
    date,
    summary: {
      onShift: rows.filter((row) => row.onShift).length,
      late: rows.filter((row) => row.lateMinutes > 0).length,
      missing: rows.filter((row) => row.status === "MISSING" || row.status === "ABSENT").length,
      monthHours: await monthHours(client, date.slice(0, 7), now),
    },
    rows,
  };
}

async function staffOf(client, userId) {
  const staff = await client.staff.findUnique({ where: { userId }, select: { id: true } });
  if (!staff) throw new AppError("STAFF_NOT_FOUND", "Only staff accounts clock in", 403);
  return staff;
}

/** The signed-in person's shifts around now and their clock state. */
export async function getMyAttendance(userId, { client = prisma, now = new Date() } = {}) {
  const staff = await staffOf(client, userId);
  const day = todayKey(now);
  const rows = (await assignmentsForDay(client, day)).filter((row) => row.staffId === staff.id).map((row) => presentRow(row, now));
  rows.sort((a, b) => a.startAt - b.startAt);
  const canCheckIn = rows.find((row) => !row.checkInAt && now >= new Date(row.startAt.getTime() - EARLY_CHECK_IN_MINUTES * 60000) && now < row.endAt) ?? null;
  const openShift = rows.find((row) => row.onShift) ?? null;
  return { date: day, rows, canCheckIn: canCheckIn?.assignmentId ?? null, canCheckOut: openShift?.assignmentId ?? null };
}

export async function checkIn(userId, { client = prisma, now = new Date() } = {}) {
  const mine = await getMyAttendance(userId, { client, now });
  if (mine.canCheckOut) throw new AppError("ALREADY_CHECKED_IN", "You are already clocked in", 409);
  if (!mine.canCheckIn) throw new AppError("NO_SHIFT_NOW", "No shift to clock in to right now", 409);
  const staff = await staffOf(client, userId);
  await client.attendance.upsert({
    where: { assignmentId: mine.canCheckIn },
    create: { assignmentId: mine.canCheckIn, staffId: staff.id, checkInAt: now },
    update: { checkInAt: now },
  });
  return getMyAttendance(userId, { client, now });
}

export async function checkOut(userId, { client = prisma, now = new Date() } = {}) {
  const mine = await getMyAttendance(userId, { client, now });
  if (!mine.canCheckOut) throw new AppError("NOT_CHECKED_IN", "You are not clocked in", 409);
  await client.attendance.update({ where: { assignmentId: mine.canCheckOut }, data: { checkOutAt: now } });
  return getMyAttendance(userId, { client, now });
}

const parseInstant = (value, field) => {
  if (value === null) return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw invalid(`${field} must be a date-time or null`);
  return new Date(value);
};

/** A manager corrects clock times, for a forgotten clock-in for example. A note is required. */
export async function correctAttendance(assignmentIdValue, body = {}, { client = prisma, editorId = null, now = new Date() } = {}) {
  const assignmentId = Number(assignmentIdValue);
  if (!Number.isSafeInteger(assignmentId) || assignmentId <= 0) throw invalid("assignmentId must be a positive integer");
  if (!body || typeof body !== "object") throw invalid("Body must be an object");
  const unknown = Object.keys(body).filter((key) => !["checkInAt", "checkOutAt", "note"].includes(key));
  if (unknown.length) throw invalid(`Unknown field: ${unknown.join(", ")}`);
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (!note) throw invalid("note is required when correcting attendance");
  if (note.length > 255) throw invalid("note must be at most 255 characters");
  const assignment = await client.staffShiftAssignment.findUnique({ where: { id: assignmentId }, include });
  if (!assignment) throw new AppError("ASSIGNMENT_NOT_FOUND", "Shift assignment not found", 404);
  const checkInAt = "checkInAt" in body ? parseInstant(body.checkInAt, "checkInAt") : assignment.attendance?.checkInAt ?? null;
  const checkOutAt = "checkOutAt" in body ? parseInstant(body.checkOutAt, "checkOutAt") : assignment.attendance?.checkOutAt ?? null;
  if (checkOutAt && !checkInAt) throw invalid("checkOutAt needs a checkInAt");
  if (checkInAt && checkOutAt && checkOutAt <= checkInAt) throw invalid("checkOutAt must be after checkInAt");
  if ((checkInAt && checkInAt > now) || (checkOutAt && checkOutAt > now)) throw invalid("Times must not be in the future");
  const data = { checkInAt, checkOutAt, note, editedById: editorId };
  const attendance = await client.attendance.upsert({ where: { assignmentId }, create: { assignmentId, staffId: assignment.staffId, ...data }, update: data });
  return presentRow({ ...assignment, attendance }, now);
}

/** Monthly timesheet: one row per shift and a total per person. */
export async function exportAttendanceXlsx(query = {}, { client = prisma, now = new Date() } = {}) {
  const month = query.month ?? todayKey(now).slice(0, 7);
  if (typeof month !== "string" || !MONTH.test(month)) throw invalid("month must be YYYY-MM");
  const start = dayjs.tz(`${month}-01`, TZ).startOf("month");
  const rows = await client.staffShiftAssignment.findMany({
    where: { workDate: { gte: dateOnly(start.format("YYYY-MM-DD")), lt: dateOnly(start.add(1, "month").format("YYYY-MM-DD")) } },
    include,
    orderBy: [{ workDate: "asc" }, { id: "asc" }],
  });
  const present = rows.map((row) => presentRow(row, now));
  const book = new ExcelJS.Workbook();
  const time = (value) => (value ? dayjs(value).tz(TZ).format("DD/MM HH:mm") : "");
  const detail = book.addWorksheet("Chi tiết");
  detail.columns = [
    { header: "Ngày", key: "date", width: 12 }, { header: "Nhân viên", key: "name", width: 26 }, { header: "Vị trí", key: "position", width: 14 },
    { header: "Ca", key: "shift", width: 16 }, { header: "Vào", key: "in", width: 14 }, { header: "Ra", key: "out", width: 14 },
    { header: "Giờ công", key: "hours", width: 10 }, { header: "Trễ (phút)", key: "late", width: 10 }, { header: "Trạng thái", key: "status", width: 14 }, { header: "Ghi chú", key: "note", width: 30 },
  ];
  for (const row of present) {
    detail.addRow({ date: row.workDate, name: row.staff.fullName, position: row.staff.position, shift: `${row.shift.name} ${row.shift.startTime.slice(0, 5)}-${row.shift.endTime.slice(0, 5)}`, in: time(row.checkInAt), out: time(row.checkOutAt), hours: row.hours ?? 0, late: row.lateMinutes, status: row.status, note: row.note ?? "" });
  }
  const totals = new Map();
  for (const row of present) {
    const total = totals.get(row.staff.id) ?? { name: row.staff.fullName, position: row.staff.position, shifts: 0, worked: 0, hours: 0, late: 0, absent: 0 };
    total.shifts += 1;
    if (row.checkInAt) total.worked += 1;
    total.hours += row.hours ?? 0;
    if (row.lateMinutes > 0) total.late += 1;
    if (row.status === "ABSENT") total.absent += 1;
    totals.set(row.staff.id, total);
  }
  const summary = book.addWorksheet("Tổng hợp");
  summary.columns = [
    { header: "Nhân viên", key: "name", width: 26 }, { header: "Vị trí", key: "position", width: 14 }, { header: "Số ca", key: "shifts", width: 8 },
    { header: "Ca đã làm", key: "worked", width: 10 }, { header: "Giờ công", key: "hours", width: 10 }, { header: "Số lần trễ", key: "late", width: 10 }, { header: "Vắng", key: "absent", width: 8 },
  ];
  for (const total of totals.values()) summary.addRow({ ...total, hours: Math.round(total.hours * 100) / 100 });
  for (const sheet of [detail, summary]) sheet.getRow(1).font = { bold: true };
  book.views = [{ activeTab: 1 }];
  return { month, buffer: Buffer.from(await book.xlsx.writeBuffer()) };
}
