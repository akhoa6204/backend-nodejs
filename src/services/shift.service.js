import { AppError } from "../utils/app-error.js";
import { prisma } from "../config/prisma.js";
import { presentShiftAssignment } from "../presenters/shift.presenter.js";
import { parseShiftDate } from "../validators/shift.validator.js";

const CREATE_FIELDS = new Set(["staffId", "shiftId", "workDate"]);

export class ShiftAssignmentError extends AppError {
  constructor(status, message) {
    super("SHIFT_ASSIGNMENT_ERROR", message, status);
    this.name = "ShiftAssignmentError";
  }
}

function positiveInteger(value, field) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ShiftAssignmentError(400, `${field} must be a positive integer`);
  }
  return value;
}

export function parseShiftAssignmentId(value) {
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return positiveInteger(parsed, "assignmentId");
}

export function parseShiftAssignmentCreate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ShiftAssignmentError(400, "Request body must be an object");
  }
  const unknown = Object.keys(body).filter((field) => !CREATE_FIELDS.has(field));
  if (unknown.length) throw new ShiftAssignmentError(400, `Unknown field: ${unknown[0]}`);
  if (!("staffId" in body) || !("shiftId" in body) || !("workDate" in body)) {
    throw new ShiftAssignmentError(400, "staffId, shiftId and workDate are required");
  }
  let workDate;
  try {
    workDate = parseShiftDate(body.workDate, "workDate");
  } catch (error) {
    throw new ShiftAssignmentError(400, error.message);
  }
  return {
    staffId: positiveInteger(body.staffId, "staffId"),
    shiftId: positiveInteger(body.shiftId, "shiftId"),
    workDate,
  };
}

const assignmentSelect = {
  id: true,
  staffId: true,
  workDate: true,
  position: true,
  shift: { select: { id: true, code: true, name: true, startTime: true, endTime: true } },
};

function requireDomainDate(value, field) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new TypeError(`${field} must be a valid Date`);
  }
}

export function buildShiftInterval(workDate, shift) {
  requireDomainDate(workDate, "workDate");
  requireDomainDate(shift?.startTime, "shift.startTime");
  requireDomainDate(shift?.endTime, "shift.endTime");
  const atTime = (time) => new Date(Date.UTC(
    workDate.getUTCFullYear(),
    workDate.getUTCMonth(),
    workDate.getUTCDate(),
    time.getUTCHours(),
    time.getUTCMinutes(),
    time.getUTCSeconds(),
    time.getUTCMilliseconds(),
  ));
  const start = atTime(shift.startTime);
  const end = atTime(shift.endTime);
  if (end <= start) end.setUTCDate(end.getUTCDate() + 1);
  return { start, end };
}

export function shiftIntervalsOverlap(workDate, firstShift, secondShift) {
  const first = buildShiftInterval(workDate, firstShift);
  const second = buildShiftInterval(workDate, secondShift);
  return second.start < first.end && second.end > first.start;
}

export function validateShiftAssignmentOverlap({ workDate, shift, existingAssignments }) {
  const overlaps = existingAssignments.some((assignment) =>
    assignment.shiftId !== shift.id && shiftIntervalsOverlap(workDate, assignment.shift, shift));
  if (overlaps) {
    throw new ShiftAssignmentError(409, "Shift assignment overlaps with an existing assignment");
  }
}

export function validateResolvedShiftAssignment({ staff, workDate, shift, existingAssignments }) {
  if (!staff?.user || staff.user.type !== "STAFF" || !staff.user.isActive) return ["EMPLOYEE_INELIGIBLE"];
  if (existingAssignments.some((assignment) => assignment.shiftId === shift.id)) return ["DUPLICATE_ASSIGNMENT"];
  try {
    validateShiftAssignmentOverlap({ workDate, shift, existingAssignments });
  } catch (error) {
    if (error instanceof ShiftAssignmentError && error.status === 409) return ["OVERLAPPING_SHIFT"];
    throw error;
  }
  return [];
}

export async function lockShiftStaffIds(tx, staffIds) {
  const ids = [...new Set(staffIds)].sort((left, right) => left - right);
  for (const staffId of ids) {
    const rows = await tx.$queryRaw`SELECT id FROM Staff WHERE id = ${staffId} FOR UPDATE`;
    if (!rows.length) throw new ShiftAssignmentError(404, "Staff not found");
  }
  return ids;
}

export async function createShiftAssignment(input, db = prisma) {
  try {
    return await db.$transaction(async (tx) => {
      await lockShiftStaffIds(tx, [input.staffId]);
      const staff = await tx.staff.findUnique({
        where: { id: input.staffId },
        select: {
          id: true,
          position: true,
          isAdmin: true,
          user: { select: { id: true, type: true, isActive: true } },
        },
      });
      if (!staff) throw new ShiftAssignmentError(404, "Staff not found");
      const shift = await tx.shift.findUnique({
        where: { id: input.shiftId },
        select: { id: true, startTime: true, endTime: true },
      });
      if (!shift) throw new ShiftAssignmentError(404, "Shift not found");

      const existingAssignments = await tx.staffShiftAssignment.findMany({
        where: { staffId: input.staffId, workDate: input.workDate },
        select: {
          shiftId: true,
          shift: { select: { id: true, startTime: true, endTime: true } },
        },
      });
      const [validationCode] = validateResolvedShiftAssignment({ staff, workDate: input.workDate, shift, existingAssignments });
      if (validationCode === "EMPLOYEE_INELIGIBLE") throw new ShiftAssignmentError(400, "Staff is not eligible for shift assignment");
      if (validationCode === "DUPLICATE_ASSIGNMENT") throw new ShiftAssignmentError(409, "Shift assignment already exists");
      if (validationCode === "OVERLAPPING_SHIFT") throw new ShiftAssignmentError(409, "Shift assignment overlaps with an existing assignment");

      const created = await tx.staffShiftAssignment.create({
        data: { ...input, position: staff.position },
        select: assignmentSelect,
      });
      return presentShiftAssignment(created);
    }, { isolationLevel: "ReadCommitted" });
  } catch (error) {
    if (error?.code === "P2002") {
      throw new ShiftAssignmentError(409, "Shift assignment already exists");
    }
    throw error;
  }
}

export async function deleteShiftAssignment(assignmentId, db = prisma) {
  const locator = await db.staffShiftAssignment.findUnique({
    where: { id: assignmentId },
    select: { id: true, staffId: true },
  });
  if (!locator) throw new ShiftAssignmentError(404, "Shift assignment not found");
  try {
    await db.$transaction(async (tx) => {
      await lockShiftStaffIds(tx, [locator.staffId]);
      const existing = await tx.staffShiftAssignment.findUnique({ where: { id: assignmentId }, select: { id: true, staffId: true } });
      if (!existing || existing.staffId !== locator.staffId) throw new ShiftAssignmentError(404, "Shift assignment not found");
      await tx.staffShiftAssignment.delete({ where: { id: assignmentId } });
    }, { isolationLevel: "ReadCommitted" });
  } catch (error) {
    if (error?.code === "P2025") throw new ShiftAssignmentError(404, "Shift assignment not found");
    throw error;
  }
}
