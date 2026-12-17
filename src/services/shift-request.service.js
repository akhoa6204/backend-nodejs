import { prisma } from "../config/prisma.js";
import { formatShiftDate, presentShiftDefinition } from "../presenters/shift.presenter.js";
import { AppError } from "../utils/app-error.js";
import { parseShiftDate } from "../validators/shift.validator.js";
import { lockShiftStaffIds, validateShiftAssignmentOverlap } from "./shift.service.js";

const HOTEL_TIME_ZONE = "Asia/Ho_Chi_Minh";
const MANAGER_ROLES = new Set(["ADMIN", "MANAGER"]);
const isManager = (user) => MANAGER_ROLES.has(user?.roleName ?? user?.role);
export const SHIFT_REQUEST_STATUSES = Object.freeze(["PENDING", "ACCEPTED", "APPROVED", "REJECTED", "CANCELLED"]);

export class ShiftRequestError extends AppError {
  constructor(status, message, code = "SHIFT_REQUEST_ERROR") {
    super(code, message, status);
    this.name = "ShiftRequestError";
  }
}

const fail = (status, message) => { throw new ShiftRequestError(status, message); };

const hotelToday = (now = new Date()) => new Date(`${new Intl.DateTimeFormat("en-CA", {
  timeZone: HOTEL_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
}).format(now)}T00:00:00.000Z`);

const positiveId = (value, field) => {
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) fail(400, `${field} must be a positive integer`);
  return parsed;
};

const optionalNote = (value, field = "note") => {
  if (value == null || value === "") return null;
  if (typeof value !== "string") fail(400, `${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > 255) fail(400, `${field} must be at most 255 characters`);
  return trimmed || null;
};

export function parseShiftRequestId(value) {
  return positiveId(value, "requestId");
}

export function parseShiftRequestCreate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Request body must be an object");
  if (body.type === "REGISTER") {
    let workDate;
    try { workDate = parseShiftDate(body.workDate, "workDate"); } catch (error) { fail(400, error.message); }
    return { type: "REGISTER", shiftId: positiveId(body.shiftId, "shiftId"), workDate, note: optionalNote(body.note) };
  }
  if (body.type === "SWAP") {
    return {
      type: "SWAP",
      assignmentId: positiveId(body.assignmentId, "assignmentId"),
      targetStaffId: positiveId(body.targetStaffId, "targetStaffId"),
      targetAssignmentId: body.targetAssignmentId == null ? null : positiveId(body.targetAssignmentId, "targetAssignmentId"),
      note: optionalNote(body.note),
    };
  }
  return fail(400, "type must be REGISTER or SWAP");
}

const ASSIGNMENT_SELECT = {
  id: true, staffId: true, shiftId: true, workDate: true, position: true,
  shift: { select: { id: true, code: true, name: true, startTime: true, endTime: true } },
};

const REQUEST_INCLUDE = {
  requester: { select: { id: true, position: true, user: { select: { fullName: true } } } },
  targetStaff: { select: { id: true, position: true, user: { select: { fullName: true } } } },
};

const presentAssignment = (assignment) => assignment && ({
  id: assignment.id,
  workDate: formatShiftDate(assignment.workDate),
  shift: presentShiftDefinition(assignment.shift),
});

const presentStaff = (staff) => staff && ({ id: staff.id, fullName: staff.user?.fullName ?? null, position: staff.position });

/** Request with the shifts it refers to, loaded in one pass for a page of rows. */
async function presentRequests(client, rows) {
  const assignmentIds = [...new Set(rows.flatMap((row) => [row.assignmentId, row.targetAssignmentId]).filter(Boolean))];
  const shiftIds = [...new Set(rows.map((row) => row.shiftId).filter(Boolean))];
  const [assignments, shifts] = await Promise.all([
    assignmentIds.length ? client.staffShiftAssignment.findMany({ where: { id: { in: assignmentIds } }, select: ASSIGNMENT_SELECT }) : [],
    shiftIds.length ? client.shift.findMany({ where: { id: { in: shiftIds } }, select: ASSIGNMENT_SELECT.shift.select }) : [],
  ]);
  const assignmentById = new Map(assignments.map((row) => [row.id, row]));
  const shiftById = new Map(shifts.map((row) => [row.id, row]));
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    status: row.status,
    requester: presentStaff(row.requester),
    targetStaff: presentStaff(row.targetStaff),
    shift: row.shiftId && shiftById.has(row.shiftId) ? presentShiftDefinition(shiftById.get(row.shiftId)) : null,
    workDate: formatShiftDate(row.workDate),
    assignment: presentAssignment(assignmentById.get(row.assignmentId)) ?? null,
    targetAssignment: presentAssignment(assignmentById.get(row.targetAssignmentId)) ?? null,
    note: row.note ?? null,
    reviewNote: row.reviewNote ?? null,
    reviewedAt: row.reviewedAt ?? null,
    createdAt: row.createdAt,
  }));
}

async function staffOfUser(client, userId) {
  const staff = await client.staff.findFirst({
    where: { userId: Number(userId), user: { is: { isActive: true } } },
    select: { id: true, position: true },
  });
  if (!staff) fail(403, "Staff profile required");
  return staff;
}

/** Managers see every request; other staff see what they asked for or what is asked of them. */
export async function listShiftRequests(client, { user, status }) {
  if (status != null && !SHIFT_REQUEST_STATUSES.includes(status)) fail(400, "status is invalid");
  const manager = isManager(user);
  const where = { ...(status ? { status } : {}) };
  if (!manager) {
    const staff = await staffOfUser(client, user.id);
    where.OR = [{ requesterId: staff.id }, { targetStaffId: staff.id }];
  }
  const rows = await client.shiftRequest.findMany({ where, include: REQUEST_INCLUDE, orderBy: [{ createdAt: "desc" }], take: 200 });
  return presentRequests(client, rows);
}

export async function createShiftRequest(client, { userId, input, now = new Date() }) {
  const staff = await staffOfUser(client, userId);
  const today = hotelToday(now);
  if (input.type === "REGISTER") {
    if (input.workDate < today) fail(400, "Không thể đăng ký ca cho ngày đã qua");
    const shift = await client.shift.findUnique({ where: { id: input.shiftId }, select: { id: true, startTime: true, endTime: true } });
    if (!shift) fail(404, "Shift not found");
    const existing = await client.staffShiftAssignment.findMany({
      where: { staffId: staff.id, workDate: input.workDate }, select: { shiftId: true, shift: { select: { id: true, startTime: true, endTime: true } } },
    });
    if (existing.some((row) => row.shiftId === shift.id)) fail(409, "Bạn đã có ca này trong ngày");
    try { validateShiftAssignmentOverlap({ workDate: input.workDate, shift, existingAssignments: existing }); } catch { fail(409, "Ca đăng ký trùng giờ với ca đã có"); }
    const duplicate = await client.shiftRequest.findFirst({
      where: { requesterId: staff.id, type: "REGISTER", shiftId: shift.id, workDate: input.workDate, status: "PENDING" }, select: { id: true },
    });
    if (duplicate) fail(409, "Đã có yêu cầu đăng ký ca này đang chờ duyệt");
    const created = await client.shiftRequest.create({
      data: { type: "REGISTER", requesterId: staff.id, shiftId: shift.id, workDate: input.workDate, note: input.note },
      include: REQUEST_INCLUDE,
    });
    return (await presentRequests(client, [created]))[0];
  }

  if (input.targetStaffId === staff.id) fail(400, "Không thể đổi ca với chính mình");
  const own = await client.staffShiftAssignment.findUnique({ where: { id: input.assignmentId }, select: ASSIGNMENT_SELECT });
  if (!own || own.staffId !== staff.id) fail(404, "Shift assignment not found");
  if (own.workDate < today) fail(400, "Không thể đổi ca đã qua");
  const target = await client.staff.findFirst({
    where: { id: input.targetStaffId, user: { is: { isActive: true, type: "STAFF" } } }, select: { id: true, position: true },
  });
  if (!target) fail(404, "Target staff not found");
  if (target.position !== staff.position) fail(400, "Chỉ đổi ca với nhân viên cùng vị trí");
  if (input.targetAssignmentId) {
    const theirs = await client.staffShiftAssignment.findUnique({ where: { id: input.targetAssignmentId }, select: ASSIGNMENT_SELECT });
    if (!theirs || theirs.staffId !== target.id) fail(404, "Target shift assignment not found");
    if (theirs.workDate < today) fail(400, "Không thể đổi ca đã qua");
  }
  const open = await client.shiftRequest.findFirst({
    where: { assignmentId: own.id, status: { in: ["PENDING", "ACCEPTED"] } }, select: { id: true },
  });
  if (open) fail(409, "Ca này đã có yêu cầu đổi đang xử lý");
  const created = await client.shiftRequest.create({
    data: {
      type: "SWAP", requesterId: staff.id, assignmentId: own.id, workDate: own.workDate, shiftId: own.shiftId,
      targetStaffId: target.id, targetAssignmentId: input.targetAssignmentId, note: input.note,
    },
    include: REQUEST_INCLUDE,
  });
  return (await presentRequests(client, [created]))[0];
}

/**
 * Colleagues a staff member can swap with: same position, active, with their
 * assignments from today for the next `days` days (to pick one to exchange).
 */
export async function listSwapColleagues(client, { userId, days = 31, now = new Date() }) {
  const staff = await staffOfUser(client, userId);
  const from = hotelToday(now);
  const to = new Date(from.getTime() + days * 86_400_000);
  const colleagues = await client.staff.findMany({
    where: { id: { not: staff.id }, position: staff.position, user: { is: { isActive: true, type: "STAFF" } } },
    select: {
      id: true, position: true, user: { select: { fullName: true } },
      shiftAssignments: { where: { workDate: { gte: from, lte: to } }, select: ASSIGNMENT_SELECT, orderBy: [{ workDate: "asc" }] },
    },
    orderBy: { id: "asc" },
  });
  return colleagues.map((row) => ({ ...presentStaff(row), assignments: row.shiftAssignments.map(presentAssignment) }));
}

async function loadRequest(client, id) {
  const request = await client.shiftRequest.findUnique({ where: { id }, include: REQUEST_INCLUDE });
  if (!request) fail(404, "Shift request not found");
  return request;
}

/** The colleague asked to take (or exchange) a shift accepts or declines. */
export async function respondToShiftRequest(client, { id, userId, accept }) {
  if (typeof accept !== "boolean") fail(400, "accept must be a boolean");
  const staff = await staffOfUser(client, userId);
  const request = await loadRequest(client, id);
  if (request.type !== "SWAP" || request.targetStaffId !== staff.id) fail(404, "Shift request not found");
  if (request.status !== "PENDING") fail(409, "Yêu cầu không còn chờ phản hồi");
  const updated = await client.shiftRequest.update({
    where: { id }, data: { status: accept ? "ACCEPTED" : "REJECTED" }, include: REQUEST_INCLUDE,
  });
  return (await presentRequests(client, [updated]))[0];
}

export async function cancelShiftRequest(client, { id, userId }) {
  const staff = await staffOfUser(client, userId);
  const request = await loadRequest(client, id);
  if (request.requesterId !== staff.id) fail(404, "Shift request not found");
  if (!["PENDING", "ACCEPTED"].includes(request.status)) fail(409, "Yêu cầu đã được xử lý");
  const updated = await client.shiftRequest.update({ where: { id }, data: { status: "CANCELLED" }, include: REQUEST_INCLUDE });
  return (await presentRequests(client, [updated]))[0];
}

async function sameDayAssignments(tx, staffId, workDate, excludeId) {
  return tx.staffShiftAssignment.findMany({
    where: { staffId, workDate, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { shiftId: true, shift: { select: { id: true, startTime: true, endTime: true } } },
  });
}

function assertFits(existing, workDate, shift, who) {
  if (existing.some((row) => row.shiftId === shift.id)) fail(409, `${who} đã có ca này trong ngày`);
  try { validateShiftAssignmentOverlap({ workDate, shift, existingAssignments: existing }); } catch { fail(409, `${who} bị trùng giờ với ca khác`); }
}

/** Manager approves or rejects. Approval applies the change to the schedule in the same transaction. */
export async function reviewShiftRequest(client, { id, reviewerId, approve, note, now = new Date() }) {
  if (typeof approve !== "boolean") fail(400, "approve must be a boolean");
  const reviewNote = optionalNote(note, "note");
  return client.$transaction(async (tx) => {
    const request = await loadRequest(tx, id);
    const reviewable = request.type === "SWAP" ? ["ACCEPTED"] : ["PENDING"];
    if (!reviewable.includes(request.status)) {
      fail(409, request.type === "SWAP" && request.status === "PENDING"
        ? "Nhân viên nhận ca chưa đồng ý"
        : "Yêu cầu đã được xử lý");
    }
    const stamp = { reviewNote, reviewedById: reviewerId ?? null, reviewedAt: now };
    if (!approve) {
      const rejected = await tx.shiftRequest.update({ where: { id }, data: { status: "REJECTED", ...stamp }, include: REQUEST_INCLUDE });
      return (await presentRequests(tx, [rejected]))[0];
    }

    if (request.type === "REGISTER") {
      await lockShiftStaffIds(tx, [request.requesterId]);
      const shift = await tx.shift.findUnique({ where: { id: request.shiftId }, select: { id: true, startTime: true, endTime: true } });
      if (!shift) fail(404, "Shift not found");
      assertFits(await sameDayAssignments(tx, request.requesterId, request.workDate), request.workDate, shift, "Nhân viên");
      await tx.staffShiftAssignment.create({
        data: { staffId: request.requesterId, shiftId: shift.id, workDate: request.workDate, position: request.requester.position },
      });
    } else {
      await lockShiftStaffIds(tx, [request.requesterId, request.targetStaffId]);
      const own = await tx.staffShiftAssignment.findUnique({ where: { id: request.assignmentId }, select: ASSIGNMENT_SELECT });
      if (!own || own.staffId !== request.requesterId) fail(409, "Ca của người yêu cầu đã thay đổi");
      const theirs = request.targetAssignmentId
        ? await tx.staffShiftAssignment.findUnique({ where: { id: request.targetAssignmentId }, select: ASSIGNMENT_SELECT })
        : null;
      if (request.targetAssignmentId && (!theirs || theirs.staffId !== request.targetStaffId)) fail(409, "Ca của người nhận đã thay đổi");
      // Target takes the requester's shift; requester takes the target's shift when exchanging.
      const targetDay = (await sameDayAssignments(tx, request.targetStaffId, own.workDate, theirs?.id))
        .filter((row) => !(theirs && row.shiftId === theirs.shiftId && +own.workDate === +theirs.workDate));
      assertFits(targetDay, own.workDate, own.shift, "Người nhận ca");
      if (theirs) {
        const requesterDay = await sameDayAssignments(tx, request.requesterId, theirs.workDate, own.id);
        assertFits(requesterDay, theirs.workDate, theirs.shift, "Người yêu cầu");
      }
      await tx.staffShiftAssignment.update({ where: { id: own.id }, data: { staffId: request.targetStaffId, position: request.targetStaff.position } });
      if (theirs) {
        await tx.staffShiftAssignment.update({ where: { id: theirs.id }, data: { staffId: request.requesterId, position: request.requester.position } });
      }
    }
    const approved = await tx.shiftRequest.update({ where: { id }, data: { status: "APPROVED", ...stamp }, include: REQUEST_INCLUDE });
    return (await presentRequests(tx, [approved]))[0];
  }, { isolationLevel: "ReadCommitted" });
}
