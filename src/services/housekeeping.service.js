import { HOUSEKEEPING_TASK_SELECT, presentHousekeepingTask } from "../presenters/housekeeping.presenter.js";
import {
  HousekeepingDomainError,
  buildHousekeepingListWhere,
  housekeepingTransitionData,
  normalizeHousekeepingStatus,
  parseHousekeepingId,
} from "../validators/housekeeping.validator.js";
import { buildOffsetMeta } from "../utils/pagination.js";

export const HOUSEKEEPING_TIME_ZONE = "Asia/Ho_Chi_Minh";

export async function resolveCurrentHousekeepingStaffId(client, userId) {
  const id = Number(userId);
  const staff = Number.isSafeInteger(id)
    ? await client.staff.findUnique({ where: { userId: id }, select: { id: true } })
    : null;
  if (!staff) throw new HousekeepingDomainError("STAFF_NOT_FOUND", "Staff not found");
  return staff.id;
}

export function housekeepingHotelClock(now = new Date()) {
  const instant = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(instant.getTime())) throw new TypeError("Invalid Housekeeping clock instant");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: HOUSEKEEPING_TIME_ZONE,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(instant);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    workDate: new Date(`${value.year}-${value.month}-${value.day}T00:00:00.000Z`),
    timeOfDay: new Date(`1970-01-01T${value.hour}:${value.minute}:${value.second}.000Z`),
  };
}

function timeValue(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
  return value.getUTCHours() * 3600 + value.getUTCMinutes() * 60 + value.getUTCSeconds();
}

export function isNormalHousekeepingShiftEligible(shift, timeOfDay) {
  const start = timeValue(shift?.startTime);
  const end = timeValue(shift?.endTime);
  const current = timeValue(timeOfDay);
  if (start === null || end === null || current === null || end < start) return false;
  return start <= current && current <= end;
}

async function eligibleHousekeepingAssignments(client, workDate, timeOfDay) {
  const assignments = await client.staffShiftAssignment.findMany({
    where: {
      workDate,
      position: "HOUSEKEEPING",
      staff: {
        is: {
          position: "HOUSEKEEPING",
          user: { is: { isActive: true } },
        },
      },
    },
    select: { staffId: true, shift: { select: { startTime: true, endTime: true } } },
  });
  return [...new Set(assignments
    .filter((assignment) => isNormalHousekeepingShiftEligible(assignment.shift, timeOfDay))
    .map((assignment) => assignment.staffId))].sort((left, right) => left - right);
}

export async function lockHousekeepingStaffRows(client, staffIds) {
  const ids = [...new Set(staffIds)].sort((left, right) => left - right);
  for (const staffId of ids) {
    await client.$queryRaw`SELECT id FROM Staff WHERE id = ${staffId} FOR UPDATE`;
  }
  return ids;
}

async function reReadLockedHousekeepingStaff(client, staffIds) {
  const eligible = [];
  for (const staffId of staffIds) {
    const rows = await client.$queryRaw`
      SELECT s.id
      FROM Staff s
      INNER JOIN \`User\` u ON u.id = s.user_id
      WHERE s.id = ${staffId}
        AND s.position = 'HOUSEKEEPING'
        AND u.is_active = TRUE
      FOR UPDATE
    `;
    if (Array.isArray(rows) && rows.length > 0) eligible.push(staffId);
  }
  return eligible;
}

async function lockedHousekeepingWorkload(client, staffId) {
  const rows = await client.$queryRaw`
    SELECT id
    FROM HousekeepingTask
    WHERE staff_id = ${staffId}
      AND status IN ('PENDING', 'IN_PROGRESS')
    ORDER BY id ASC
    FOR UPDATE
  `;
  return Array.isArray(rows) ? rows.length : 0;
}

export async function selectAvailableHousekeepingStaff(
  client,
  now = new Date(),
  { lockCandidates = false } = {},
) {
  const { workDate, timeOfDay } = housekeepingHotelClock(now);
  let staffIds = await eligibleHousekeepingAssignments(client, workDate, timeOfDay);
  if (!staffIds.length) return { staffId: null, workDate };
  if (lockCandidates) {
    await lockHousekeepingStaffRows(client, staffIds);
    // Current reads keep this safe inside both READ COMMITTED standalone creates
    // and the pre-existing Booking transactions that may use REPEATABLE READ.
    staffIds = await reReadLockedHousekeepingStaff(client, staffIds);
  }
  if (!staffIds.length) return { staffId: null, workDate };
  const workloads = await Promise.all(staffIds.map(async (staffId) => ({
    staffId,
    count: lockCandidates
      ? await lockedHousekeepingWorkload(client, staffId)
      : await client.housekeepingTask.count({
          where: { staffId, status: { in: ["PENDING", "IN_PROGRESS"] } },
        }),
  })));
  workloads.sort((left, right) => left.count - right.count || left.staffId - right.staffId);
  return { staffId: workloads[0].staffId, workDate };
}

async function lockHousekeepingBooking(client, bookingId) {
  if (bookingId == null) return null;
  const rows = await client.$queryRaw`SELECT id FROM Booking WHERE id = ${bookingId} FOR UPDATE`;
  if (!Array.isArray(rows) || rows.length === 0)
    throw new HousekeepingDomainError("BOOKING_NOT_FOUND", "Booking not found");
  return requireHousekeepingBooking(client, bookingId);
}

async function lockHousekeepingRoom(client, roomId) {
  const rows = await client.$queryRaw`SELECT id FROM Room WHERE id = ${roomId} FOR UPDATE`;
  if (!Array.isArray(rows) || rows.length === 0)
    throw new HousekeepingDomainError("ROOM_NOT_FOUND", "Room not found");
  return requireHousekeepingRoom(client, roomId);
}

export async function createHousekeepingTaskInTransaction(client, input, now = new Date()) {
  if (!client?.$queryRaw || !client?.housekeepingTask?.findFirst || !client?.housekeepingTask?.create)
    throw new HousekeepingDomainError("INVALID_TRANSACTION_CLIENT", "Transaction client cannot create Housekeeping task");

  const booking = await lockHousekeepingBooking(client, input.bookingId);
  await lockHousekeepingRoom(client, input.roomId);
  ensureBookingRoomCompatibility({ booking, roomId: input.roomId, type: input.type });

  const duplicate = await client.housekeepingTask.findFirst({
    where: {
      roomId: input.roomId,
      type: input.type,
      status: { in: ["PENDING", "IN_PROGRESS"] },
      ...(input.bookingId == null ? {} : { bookingId: input.bookingId }),
    },
    select: { id: true },
  });
  if (duplicate)
    throw new HousekeepingDomainError("TASK_CONFLICT", "Housekeeping task already exists");

  let staffId = null;
  let workDate;
  if (input.staffId != null) {
    await lockHousekeepingStaffRows(client, [input.staffId]);
    staffId = (await requireEligibleHousekeepingStaff(client, input.staffId)).id;
    ({ workDate } = housekeepingHotelClock(now));
  } else {
    ({ staffId, workDate } = await selectAvailableHousekeepingStaff(client, now, {
      lockCandidates: true,
    }));
  }

  return client.housekeepingTask.create({
    data: {
      roomId: input.roomId,
      bookingId: input.bookingId,
      type: input.type,
      status: "PENDING",
      workDate,
      ...(input.note === undefined ? {} : { note: input.note }),
      ...(staffId == null ? {} : { staffId }),
    },
    select: HOUSEKEEPING_TASK_SELECT,
  });
}

export function createHousekeepingTask(client, input, now = new Date()) {
  if (!client?.$transaction)
    throw new HousekeepingDomainError("INVALID_TRANSACTION_CLIENT", "Prisma client cannot create Housekeeping task");
  // READ COMMITTED makes every authoritative re-read observe the transaction
  // that just released the Room/Staff lock instead of an earlier RR snapshot.
  return client.$transaction(
    (tx) => createHousekeepingTaskInTransaction(tx, input, now),
    { isolationLevel: "ReadCommitted" },
  );
}

async function lockHousekeepingUpdateScope(client, locator, targetStaffId) {
  if (locator.bookingId != null) {
    const bookingRows = await client.$queryRaw`
      SELECT id FROM Booking WHERE id = ${locator.bookingId} FOR UPDATE
    `;
    if (!Array.isArray(bookingRows) || bookingRows.length === 0)
      throw new HousekeepingDomainError("BOOKING_NOT_FOUND", "Booking not found");
  }
  const roomRows = await client.$queryRaw`
    SELECT id FROM Room WHERE id = ${locator.roomId} FOR UPDATE
  `;
  if (!Array.isArray(roomRows) || roomRows.length === 0)
    throw new HousekeepingDomainError("ROOM_NOT_FOUND", "Room not found");
  if (targetStaffId != null) await lockHousekeepingStaffRows(client, [targetStaffId]);
  const taskRows = await client.$queryRaw`
    SELECT id FROM HousekeepingTask WHERE id = ${locator.id} FOR UPDATE
  `;
  if (!Array.isArray(taskRows) || taskRows.length === 0)
    throw new HousekeepingDomainError("TASK_NOT_FOUND", "Housekeeping task not found");
}

export async function updateHousekeepingTaskInTransaction(
  client,
  { locator, input, authenticatedUserId, targetStaffId = null, now = new Date() },
) {
  if (!client?.$queryRaw || !client?.housekeepingTask?.findUnique || !client?.housekeepingTask?.update)
    throw new HousekeepingDomainError("INVALID_TRANSACTION_CLIENT", "Transaction client cannot update Housekeeping task");

  await lockHousekeepingUpdateScope(client, locator, targetStaffId);
  const existing = await client.housekeepingTask.findUnique({
    where: { id: locator.id }, select: HOUSEKEEPING_TASK_SELECT,
  });
  if (!existing) throw new HousekeepingDomainError("TASK_NOT_FOUND", "Housekeeping task not found");
  if (existing.roomId !== locator.roomId || existing.bookingId !== locator.bookingId)
    throw new HousekeepingDomainError("TASK_CONFLICT", "Housekeeping task scope changed during update");

  const room = await client.room.findUnique({
    where: { id: existing.roomId }, select: { id: true, status: true },
  });
  if (!room) throw new HousekeepingDomainError("ROOM_NOT_FOUND", "Room not found");

  let staffId;
  if (Object.hasOwn(input, "staffId")) {
    staffId = (await requireEligibleHousekeepingStaff(client, input.staffId)).id;
  }
  if (!Object.hasOwn(input, "staffId") && existing.staffId == null) {
    const userId = Number(authenticatedUserId);
    const currentStaff = Number.isSafeInteger(userId)
      ? await client.staff.findUnique({ where: { userId }, select: { id: true } })
      : null;
    // Preserve the existing policy: implicit self-claim applies only while the
    // authoritative locked task is still unassigned.
    if (currentStaff && currentStaff.id === targetStaffId) staffId = currentStaff.id;
  }

  const firstCompletion = input.status === "DONE" && existing.status !== "DONE";
  const task = await client.housekeepingTask.update({
    where: { id: existing.id },
    data: {
      ...(input.status === undefined ? {} : housekeepingTransitionData(existing, input.status, now)),
      ...(input.note === undefined ? {} : { note: input.note }),
      ...(staffId === undefined ? {} : { staffId }),
    },
    select: HOUSEKEEPING_TASK_SELECT,
  });

  let resultingRoomStatus = room.status;
  if (firstCompletion && existing.type === "CLEANING" && room.status !== "OUT_OF_SERVICE") {
    const occupied = await client.booking.findFirst({
      where: { roomId: room.id, status: "CHECKED_IN" }, select: { id: true },
    });
    resultingRoomStatus = occupied ? "OCCUPIED_CLEAN" : "VACANT_CLEAN";
    await client.room.update({
      where: { id: room.id }, data: { status: resultingRoomStatus },
    });
  }

  return {
    task,
    resultingRoomStatus,
    inspectionCompleted: firstCompletion && existing.type === "INSPECTION" && existing.bookingId != null,
  };
}

export async function updateHousekeepingTask(
  client,
  { id, input, authenticatedUserId, now = new Date() },
) {
  if (!client?.housekeepingTask?.findUnique || !client?.$transaction)
    throw new HousekeepingDomainError("INVALID_TRANSACTION_CLIENT", "Prisma client cannot update Housekeeping task");
  const locator = await client.housekeepingTask.findUnique({
    where: { id }, select: { id: true, roomId: true, bookingId: true },
  });
  if (!locator) throw new HousekeepingDomainError("TASK_NOT_FOUND", "Housekeeping task not found");
  let targetStaffId = Object.hasOwn(input, "staffId") ? input.staffId : null;
  if (targetStaffId == null) {
    const userId = Number(authenticatedUserId);
    const currentStaff = Number.isSafeInteger(userId)
      ? await client.staff.findUnique({ where: { userId }, select: { id: true } })
      : null;
    targetStaffId = currentStaff?.id ?? null;
  }
  return client.$transaction(
    (tx) => updateHousekeepingTaskInTransaction(tx, {
      locator, input, authenticatedUserId, targetStaffId, now,
    }),
    { isolationLevel: "ReadCommitted" },
  );
}

export async function requireHousekeepingRoom(client, roomId) {
  const room = await client.room.findFirst({
    where: { id: roomId, isActive: true },
    select: { id: true },
  });
  if (!room) throw new HousekeepingDomainError("ROOM_NOT_FOUND", "Room not found");
  return room;
}

export async function requireHousekeepingBooking(client, bookingId) {
  if (bookingId == null) return null;
  const booking = await client.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, roomId: true },
  });
  if (!booking) throw new HousekeepingDomainError("BOOKING_NOT_FOUND", "Booking not found");
  return booking;
}

export async function requireEligibleHousekeepingStaff(client, staffId) {
  if (staffId == null) return null;
  const staff = await client.staff.findUnique({
    where: { id: staffId },
    select: { id: true, position: true, user: { select: { isActive: true } } },
  });
  if (!staff) throw new HousekeepingDomainError("STAFF_NOT_FOUND", "Staff not found");
  if (staff.position !== "HOUSEKEEPING" || !staff.user?.isActive)
    throw new HousekeepingDomainError("STAFF_INELIGIBLE", "Staff is not eligible for housekeeping assignment");
  return staff;
}

export function ensureBookingRoomCompatibility({ booking, roomId, type }) {
  // INSPECTION is checkout evidence for the Booking's current Room. CLEANING
  // may legitimately describe the previous Room after checked-in reassignment.
  if (booking && type === "INSPECTION" && booking.roomId !== roomId)
    throw new HousekeepingDomainError("BOOKING_ROOM_MISMATCH", "Inspection Room must match Booking Room");
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listHousekeepingTasks(client, { page, limit, skip, query = {}, mineForUserId } = {}) {
  const { q = "", bookingId: bookingIdValue } = query;
  const status = query.status === undefined ? undefined : normalizeHousekeepingStatus(query.status);
  const bookingId = parseHousekeepingId(bookingIdValue, "bookingId", { optional: true });
  const staffId = mineForUserId === undefined
    ? undefined
    : await resolveCurrentHousekeepingStaffId(client, mineForUserId);
  const where = buildHousekeepingListWhere({ status, bookingId, q, staffId });
  const [tasks, total] = await client.$transaction([
    client.housekeepingTask.findMany({
      where,
      skip,
      take: limit,
      orderBy: { workDate: "desc" },
      select: HOUSEKEEPING_TASK_SELECT,
    }),
    client.housekeepingTask.count({ where }),
  ]);
  return { items: tasks.map(presentHousekeepingTask), pagination: buildOffsetMeta({ page, limit, total }) };
}

export async function getHousekeepingTask(client, rawId) {
  const id = parseHousekeepingId(rawId, "id");
  const task = await client.housekeepingTask.findUnique({ where: { id }, select: HOUSEKEEPING_TASK_SELECT });
  if (!task) throw new HousekeepingDomainError("TASK_NOT_FOUND", "Housekeeping task not found");
  return presentHousekeepingTask(task);
}

/**
 * "Tự động phân công": gives every unassigned, pending task of today (and earlier)
 * to the housekeeping staff on shift now, least busy first. Inspections go first.
 * When loads are close, a person keeps to the floor they already work on.
 */
export async function autoAssignHousekeepingTasks(client, now = new Date()) {
  return client.$transaction(async (tx) => {
    const { workDate, timeOfDay } = housekeepingHotelClock(now);
    const staffIds = await eligibleHousekeepingAssignments(tx, workDate, timeOfDay);
    const tasks = await tx.housekeepingTask.findMany({
      where: { staffId: null, status: "PENDING", workDate: { lte: workDate } },
      select: { id: true, type: true, room: { select: { floor: true } } },
      orderBy: [{ workDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
    if (!staffIds.length || !tasks.length)
      return { assigned: 0, unassigned: tasks.length, staffOnShift: staffIds.length, byStaff: [] };
    await lockHousekeepingStaffRows(tx, staffIds);
    const load = new Map();
    for (const staffId of staffIds)
      load.set(staffId, await tx.housekeepingTask.count({ where: { staffId, status: { in: ["PENDING", "IN_PROGRESS"] } } }));
    const floorOf = new Map();
    const ordered = [...tasks].sort((a, b) => (a.type === "INSPECTION" ? 0 : 1) - (b.type === "INSPECTION" ? 0 : 1));
    const assignedCount = new Map();
    for (const task of ordered) {
      const floor = task.room?.floor ?? null;
      const min = Math.min(...load.values());
      // Among the least busy (within one task), prefer someone already on this floor.
      const candidates = staffIds.filter((id) => load.get(id) <= min + 1);
      const sameFloor = floor == null ? [] : candidates.filter((id) => floorOf.get(id) === floor);
      const pick = (sameFloor.length ? sameFloor : candidates.filter((id) => load.get(id) === min))
        .sort((a, b) => load.get(a) - load.get(b) || a - b)[0];
      await tx.housekeepingTask.update({ where: { id: task.id }, data: { staffId: pick } });
      load.set(pick, load.get(pick) + 1);
      assignedCount.set(pick, (assignedCount.get(pick) ?? 0) + 1);
      if (floor != null) floorOf.set(pick, floor);
    }
    const names = await tx.staff.findMany({ where: { id: { in: [...assignedCount.keys()] } }, select: { id: true, user: { select: { fullName: true } } } });
    const nameOf = new Map(names.map((staff) => [staff.id, staff.user?.fullName ?? null]));
    return {
      assigned: tasks.length,
      unassigned: 0,
      staffOnShift: staffIds.length,
      byStaff: [...assignedCount.entries()].map(([staffId, count]) => ({ staffId, fullName: nameOf.get(staffId) ?? null, count })),
    };
  });
}
