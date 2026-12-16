import { canonicalStaffPosition } from "../constants/shift.constants.js";

export function formatShiftDate(value) {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString().slice(0, 10)
    : null;
}

export function formatShiftTime(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
  return [value.getUTCHours(), value.getUTCMinutes(), value.getUTCSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function presentShiftDefinition(shift) {
  return {
    id: shift.id,
    code: shift.code,
    name: shift.name,
    startTime: formatShiftTime(shift.startTime),
    endTime: formatShiftTime(shift.endTime),
  };
}

export function presentShiftAssignment(assignment) {
  return {
    id: assignment.id,
    staffId: assignment.staffId,
    workDate: formatShiftDate(assignment.workDate),
    position: assignment.position,
    shift: presentShiftDefinition(assignment.shift),
  };
}

export function presentStaffSchedule(staff, assignments = []) {
  return {
    staff: {
      id: staff.id,
      userId: staff.user.id,
      fullName: staff.user.fullName,
      phone: staff.user.phone ?? null,
      email: staff.user.email,
      position: canonicalStaffPosition(staff),
    },
    assignments: assignments.map(presentShiftAssignment),
  };
}

export function compareScheduleStaff({ sortField, sortDirection }) {
  const direction = sortDirection === "desc" ? -1 : 1;
  return (left, right) => {
    const value = (staff) => sortField === "name"
      ? staff.user.fullName
      : sortField === "email"
        ? staff.user.email
        : canonicalStaffPosition(staff);
    const compared = String(value(left) ?? "").localeCompare(String(value(right) ?? ""), undefined, {
      sensitivity: "base",
    });
    return compared ? compared * direction : left.id - right.id;
  };
}
