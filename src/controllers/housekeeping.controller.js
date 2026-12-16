import { prisma } from "../config/prisma.js";
import { buildOffsetMeta, parsePageLimit } from "../utils/pagination.js";
import { bad, success } from "../utils/response.js";
import { publishRoomInspected } from "../integrations/realtime/room-inspection.realtime.js";
import baseLogger from "../utils/logger.js";
import {
  HOUSEKEEPING_TASK_SELECT,
  HousekeepingDomainError,
  buildHousekeepingListWhere,
  mapHousekeepingError,
  normalizeHousekeepingStatus,
  parseHousekeepingId,
  presentHousekeepingTask,
  validateHousekeepingCreate,
  validateHousekeepingUpdate,
} from "../contracts/housekeeping.contract.js";
import {
  createHousekeepingTask,
  resolveCurrentHousekeepingStaffId,
  updateHousekeepingTask,
} from "../services/housekeeping.service.js";

const logger = baseLogger.child({ module: "HousekeepingController" });

function fail(req, res, error, operation) {
  const mapped = mapHousekeepingError(error);
  if (mapped.status >= 500)
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        taskId: req.params?.id,
        bookingId: req.body?.bookingId ?? req.query?.bookingId,
        roomId: req.body?.roomId,
        staffId: req.body?.staffId,
      },
      `${operation} housekeeping task failed`,
    );
  return bad(res, mapped.message, mapped.status);
}

async function listTasks(req, res, { mine = false } = {}) {
  try {
    const { page, limit, skip } = parsePageLimit(req, {
      maxLimit: 100,
      defaultLimit: 10,
    });
    const { q = "", bookingId: bookingIdValue } = req.query || {};
    const status =
      req.query?.status === undefined
        ? undefined
        : normalizeHousekeepingStatus(req.query.status);
    const bookingId = parseHousekeepingId(bookingIdValue, "bookingId", {
      optional: true,
    });
    let staffId;
    if (mine) {
      staffId = await resolveCurrentHousekeepingStaffId(prisma, req.user.id);
    }
    const where = buildHousekeepingListWhere({ status, bookingId, q, staffId });
    const [tasks, total] = await prisma.$transaction([
      prisma.housekeepingTask.findMany({
        where,
        skip,
        take: limit,
        orderBy: { workDate: "desc" },
        select: HOUSEKEEPING_TASK_SELECT,
      }),
      prisma.housekeepingTask.count({ where }),
    ]);
    return success(
      res,
      tasks.map(presentHousekeepingTask),
      "OK",
      200,
      buildOffsetMeta({ page, limit, total }),
    );
  } catch (error) {
    return fail(req, res, error, mine ? "List current staff" : "List");
  }
}

export function list(req, res) {
  return listTasks(req, res);
}

export function listMine(req, res) {
  return listTasks(req, res, { mine: true });
}

export async function getById(req, res) {
  try {
    const id = parseHousekeepingId(req.params?.id, "id");
    const task = await prisma.housekeepingTask.findUnique({
      where: { id },
      select: HOUSEKEEPING_TASK_SELECT,
    });
    if (!task)
      throw new HousekeepingDomainError(
        "TASK_NOT_FOUND",
        "Housekeeping task not found",
      );
    return success(res, presentHousekeepingTask(task), "OK", 200);
  } catch (error) {
    return fail(req, res, error, "Get");
  }
}

export async function create(req, res) {
  try {
    const input = validateHousekeepingCreate(req.body);
    const task = await createHousekeepingTask(prisma, input, new Date());
    return success(
      res,
      presentHousekeepingTask(task),
      "Housekeeping task created successfully",
      201,
    );
  } catch (error) {
    return fail(req, res, error, "Create");
  }
}

export async function update(req, res) {
  try {
    const id = parseHousekeepingId(req.params?.id, "id");
    const input = validateHousekeepingUpdate(req.body);
    const result = await updateHousekeepingTask(prisma, {
      id,
      input,
      authenticatedUserId: req.user.id,
      now: new Date(),
    });

    if (result.inspectionCompleted) {
      try {
        publishRoomInspected({
          bookingId: result.task.bookingId,
          inspectionTaskId: result.task.id,
        });
      } catch (error) {
        logger.warn(
          {
            err: error,
            taskId: result.task.id,
            bookingId: result.task.bookingId,
          },
          "Housekeeping inspection socket emit failed",
        );
      }
    }
    return success(res, presentHousekeepingTask(result.task), "OK", 200);
  } catch (error) {
    return fail(req, res, error, "Update");
  }
}
