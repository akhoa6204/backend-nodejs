import { AppError } from "../utils/app-error.js";
import ExcelJS from "exceljs";
import { prisma } from "../config/prisma.js";
import { canonicalStaffPosition } from "../constants/shift.constants.js";
import { formatShiftDate, presentShiftDefinition } from "../presenters/shift.presenter.js";
import { lockShiftStaffIds, validateResolvedShiftAssignment } from "./shift.service.js";

const MAX_ROWS = 5000;
const REQUIRED_HEADERS = ["email", "work date", "shift code"];
const ROW_FIELDS = new Set(["rowNumber", "email", "workDate", "shiftCode", "originalEmail", "originalWorkDate", "originalShiftCode"]);

export class ShiftImportError extends AppError {
  constructor(status, message) {
    super("SHIFT_IMPORT_ERROR", message, status);
    this.name = "ShiftImportError";
  }
}

const text = (value) => value == null ? "" : String(value).trim();
const emailKey = (value) => text(value).toLowerCase();
const shiftKey = (value) => text(value).toUpperCase();

export function parseImportDate(value) {
  const raw = text(value);
  let iso = raw;
  const localized = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  if (localized) iso = `${localized[3]}-${localized[2].padStart(2, "0")}-${localized[1].padStart(2, "0")}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? parsed : null;
}

function cellText(cell) {
  const value = cell?.value;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (value && typeof value === "object") {
    if ("result" in value) return text(value.result);
    if ("text" in value) return text(value.text);
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text || "").join("").trim();
  }
  return text(cell?.text ?? value);
}

export async function parseShiftWorkbook(file) {
  if (!file?.buffer?.length || !file.originalname?.toLowerCase().endsWith(".xlsx")) {
    throw new ShiftImportError(400, "Invalid shift import file");
  }
  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.buffer);
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.actualRowCount === 0) throw new ShiftImportError(400, "Invalid shift import file");
    let headerRow = null;
    sheet.eachRow({ includeEmpty: false }, (row) => { if (!headerRow) headerRow = row; });
    const header = new Map();
    headerRow?.eachCell((cell, column) => header.set(cellText(cell).toLowerCase(), column));
    if (!REQUIRED_HEADERS.every((name) => header.has(name))) throw new ShiftImportError(400, "Invalid shift import headers");
    const rows = [];
    for (let number = headerRow.number + 1; number <= sheet.rowCount; number += 1) {
      const row = sheet.getRow(number);
      const email = cellText(row.getCell(header.get("email")));
      const rawDateCell = row.getCell(header.get("work date"));
      const workDate = rawDateCell.value instanceof Date ? rawDateCell.value.toISOString().slice(0, 10) : cellText(rawDateCell);
      const shiftCode = cellText(row.getCell(header.get("shift code")));
      if (!email && !workDate && !shiftCode) continue;
      if (rows.length >= MAX_ROWS) throw new ShiftImportError(400, "Shift import exceeds 5000 rows");
      rows.push({ rowNumber: number, email, workDate, shiftCode, originalEmail: email, originalWorkDate: workDate, originalShiftCode: shiftCode });
    }
    return rows;
  } catch (error) {
    if (error instanceof ShiftImportError) throw error;
    throw new ShiftImportError(400, "Invalid shift import file");
  }
}

export function parseImportRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => key !== "rows") || !Array.isArray(body.rows)) {
    throw new ShiftImportError(400, "rows must be an array");
  }
  return body.rows.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).some((key) => !ROW_FIELDS.has(key))) {
      throw new ShiftImportError(400, "Invalid shift import row");
    }
    return row;
  });
}

function safeEmployee(staff) {
  if (!staff) return null;
  return { id: staff.id, userId: staff.user.id, fullName: staff.user.fullName, email: staff.user.email,
    phone: staff.user.phone ?? null, roleName: canonicalStaffPosition(staff), active: staff.user.isActive };
}

const key = (staffId, workDate) => `${staffId}|${formatShiftDate(workDate)}`;

export async function validateShiftImportRows(sourceRows, db = prisma) {
  const parsed = sourceRows.map((source) => {
    const workDate = parseImportDate(source.workDate);
    return { source, email: emailKey(source.email), shiftCode: shiftKey(source.shiftCode), workDate,
      parsingErrors: workDate ? [] : ["INVALID_DATE"] };
  });
  const emails = [...new Set(parsed.map((row) => row.email).filter(Boolean))];
  const codes = [...new Set(parsed.map((row) => row.shiftCode).filter(Boolean))];
  const staffs = emails.length ? await db.staff.findMany({
    where: { user: { is: { email: { in: emails } } } },
    select: { id: true, position: true, isAdmin: true, user: { select: { id: true, fullName: true, email: true, phone: true, type: true, isActive: true } } },
  }) : [];
  const shifts = codes.length ? await db.shift.findMany({ where: { code: { in: codes } },
    select: { id: true, code: true, name: true, startTime: true, endTime: true } }) : [];
  const staffByEmail = new Map(staffs.map((staff) => [emailKey(staff.user.email), staff]));
  const shiftByCode = new Map(shifts.map((shift) => [shiftKey(shift.code), shift]));
  const dates = parsed.map((row) => row.workDate).filter(Boolean);
  const staffIds = [...new Set(parsed.map((row) => staffByEmail.get(row.email)?.id).filter(Boolean))];
  const existing = staffIds.length && dates.length ? await db.staffShiftAssignment.findMany({
    where: { staffId: { in: staffIds }, workDate: { gte: new Date(Math.min(...dates)), lte: new Date(Math.max(...dates)) } },
    select: { staffId: true, shiftId: true, workDate: true, shift: { select: { id: true, startTime: true, endTime: true } } },
  }) : [];
  const byStaffDate = new Map();
  for (const item of existing) {
    const mapKey = key(item.staffId, item.workDate);
    if (!byStaffDate.has(mapKey)) byStaffDate.set(mapKey, []);
    byStaffDate.get(mapKey).push(item);
  }
  const rows = [];
  const assignments = [];
  for (const row of parsed) {
    const staff = staffByEmail.get(row.email);
    const shift = shiftByCode.get(row.shiftCode);
    const errors = [...row.parsingErrors];
    if (!staff) errors.push("EMPLOYEE_NOT_FOUND");
    if (!shift) errors.push("SHIFT_NOT_FOUND");
    if (staff && shift && row.workDate && !errors.length) {
      const comparable = byStaffDate.get(key(staff.id, row.workDate)) || [];
      errors.push(...validateResolvedShiftAssignment({ staff, workDate: row.workDate, shift, existingAssignments: comparable }));
      if (!errors.length) {
        const prepared = { staffId: staff.id, shiftId: shift.id, workDate: row.workDate, position: staff.position };
        assignments.push(prepared);
        comparable.push({ ...prepared, shift });
        byStaffDate.set(key(staff.id, row.workDate), comparable);
      }
    }
    rows.push({ rowNumber: row.source.rowNumber ?? null, email: text(row.source.email),
      workDate: row.workDate ? formatShiftDate(row.workDate) : text(row.source.workDate), shiftCode: row.shiftCode,
      originalEmail: text(row.source.originalEmail ?? row.source.email), originalWorkDate: text(row.source.originalWorkDate ?? row.source.workDate),
      originalShiftCode: text(row.source.originalShiftCode ?? row.source.shiftCode), employee: safeEmployee(staff),
      shift: shift ? presentShiftDefinition(shift) : null, status: errors.length ? "INVALID" : "VALID", validationErrors: [...new Set(errors)] });
  }
  const validRows = rows.filter((row) => row.status === "VALID").length;
  return { preview: { summary: { totalRows: rows.length, validRows, invalidRows: rows.length - validRows },
    dateRange: { startDate: dates.length ? formatShiftDate(new Date(Math.min(...dates))) : null,
      endDate: dates.length ? formatShiftDate(new Date(Math.max(...dates))) : null }, rows }, assignments };
}

export async function confirmShiftImport(rows, db = prisma) {
  try {
    return await db.$transaction(async (tx) => {
      const emails = [...new Set(rows.map((row) => emailKey(row.email)).filter(Boolean))];
      const locators = emails.length ? await tx.staff.findMany({
        where: { user: { is: { email: { in: emails } } } },
        select: { id: true },
      }) : [];
      await lockShiftStaffIds(tx, locators.map((staff) => staff.id));
      const result = await validateShiftImportRows(rows, tx);
      if (result.preview.summary.invalidRows) throw new ShiftImportError(400, "Shift import contains invalid rows");
      if (result.assignments.length) await tx.staffShiftAssignment.createMany({ data: result.assignments });
      return { imported: result.assignments.length };
    }, { isolationLevel: "ReadCommitted" });
  } catch (error) {
    if (error?.code === "P2002") throw new ShiftImportError(409, "Shift assignment already exists");
    throw error;
  }
}
