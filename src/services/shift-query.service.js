import { AppError } from "../utils/app-error.js";
import { internalStaffPosition } from "../constants/shift.constants.js";
import { compareScheduleStaff, presentShiftDefinition, presentStaffSchedule } from "../presenters/shift.presenter.js";

const SCHEDULE_STAFF_SELECT = {
  id: true,
  position: true,
  isAdmin: true,
  user: { select: { id: true, fullName: true, phone: true, email: true, isActive: true } },
};

const ASSIGNMENT_SELECT = {
  id: true, staffId: true, workDate: true, position: true,
  shift: { select: { id: true, code: true, name: true, startTime: true, endTime: true } },
};

export async function listStaffSchedulePage(client, input) {
  if (input.position === "USER") return { items: [], total: 0 };

  const mappedPosition = internalStaffPosition(input.position);
  const staffs = await client.staff.findMany({
    where: {
      user: {
        is: {
          isActive: true,
          ...(input.q ? {
            OR: [
              { fullName: { contains: input.q } },
              { email: { contains: input.q } },
            ],
          } : {}),
        },
      },
      ...(input.position === "ADMIN"
        ? { isAdmin: true }
        : mappedPosition
          ? { position: mappedPosition, isAdmin: false }
          : {}),
    },
    select: SCHEDULE_STAFF_SELECT,
  });
  staffs.sort(compareScheduleStaff(input));
  const total = staffs.length;
  const pageStaffs = staffs.slice(
    input.skip,
    input.skip + input.limit,
  );
  const staffIds = pageStaffs.map((staff) => staff.id);
  const assignments = await client.staffShiftAssignment.findMany({
    where: {
      staffId: { in: staffIds },
      workDate: { gte: input.startDate, lte: input.endDate },
    },
    select: ASSIGNMENT_SELECT,
    orderBy: [
      { workDate: "asc" },
      { shift: { startTime: "asc" } },
      { id: "asc" },
    ],
  });
  const byStaff = new Map();
  for (const assignment of assignments) {
    if (!byStaff.has(assignment.staffId)) byStaff.set(assignment.staffId, []);
    byStaff.get(assignment.staffId).push(assignment);
  }
  return {
    items: pageStaffs.map((staff) =>
      presentStaffSchedule(staff, byStaff.get(staff.id) || [])),
    total,
  };
}

export async function listOwnStaffSchedule(client, { userId, startDate, endDate }) {
  const staff = await client.staff.findFirst({
    where: { userId, user: { is: { isActive: true } } },
    select: SCHEDULE_STAFF_SELECT,
  });
  if (!staff) return null;
  const assignments = await client.staffShiftAssignment.findMany({
    where: { staffId: staff.id, workDate: { gte: startDate, lte: endDate } },
    select: ASSIGNMENT_SELECT,
    orderBy: [
      { workDate: "asc" },
      { shift: { startTime: "asc" } },
      { id: "asc" },
    ],
  });
  return [presentStaffSchedule(staff, assignments)];
}

export async function listShiftDefinitions(client) {
  const shifts = await client.shift.findMany({
    select: { id: true, code: true, name: true, startTime: true, endTime: true },
    orderBy: { id: "asc" },
  });
  return shifts.map(presentShiftDefinition);
}

export async function getOwnStaffScheduleOrThrow(client, input) {
  const schedule = await listOwnStaffSchedule(client, input);
  if (!schedule) throw new AppError("STAFF_NOT_FOUND", "Staff not found", 404);
  return schedule;
}
