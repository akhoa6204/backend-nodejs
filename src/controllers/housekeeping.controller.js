import { prisma } from "../config/prisma.js";
import { presentHousekeepingTask } from "../presenters/housekeeping.presenter.js";
import {
  mapHousekeepingError,
  validateHousekeepingCreate,
  validateHousekeepingUpdate,
  parseHousekeepingId,
} from "../validators/housekeeping.validator.js";
import { publishRoomInspected } from "../integrations/realtime/room-inspection.realtime.js";
import {
  autoAssignHousekeepingTasks,
  createHousekeepingTask,
  getHousekeepingTask,
  listHousekeepingTasks,
  updateHousekeepingTask,
} from "../services/housekeeping.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import baseLogger from "../utils/logger.js";
import { parsePageLimit } from "../utils/pagination.js";
import { success } from "../utils/response.js";

const logger = baseLogger.child({ module: "HousekeepingController" });
const options = { mapError: mapHousekeepingError };

const listFor = (mine, name) => asyncHandler(async (req, res) => {
  const paging = parsePageLimit(req, { maxLimit: 100, defaultLimit: 10 });
  const { items, pagination } = await listHousekeepingTasks(prisma, {
    ...paging,
    query: req.query || {},
    mineForUserId: mine ? req.user.id : undefined,
  });
  return success(res, items, "OK", 200, pagination);
}, { ...options, name });

export const list = listFor(false, "list");
export const listMine = listFor(true, "listMine");

export const getById = asyncHandler(async function getById(req, res) {
  return success(res, await getHousekeepingTask(prisma, req.params?.id), "OK", 200);
}, options);

export const create = asyncHandler(async function create(req, res) {
  const input = validateHousekeepingCreate(req.body);
  const task = await createHousekeepingTask(prisma, input, new Date());
  return success(res, presentHousekeepingTask(task), "Housekeeping task created successfully", 201);
}, options);

export const update = asyncHandler(async function update(req, res) {
  const id = parseHousekeepingId(req.params?.id, "id");
  const input = validateHousekeepingUpdate(req.body);
  const result = await updateHousekeepingTask(prisma, {
    id, input, authenticatedUserId: req.user.id, now: new Date(),
  });
  if (result.inspectionCompleted) {
    // Realtime is best-effort: the task update is already committed.
    try {
      publishRoomInspected({
        bookingId: result.task.bookingId,
        inspectionTaskId: result.task.id,
      });
    } catch (error) {
      logger.warn(
        { err: error, taskId: result.task.id, bookingId: result.task.bookingId },
        "Housekeeping inspection socket emit failed",
      );
    }
  }
  return success(res, presentHousekeepingTask(result.task), "OK", 200);
}, options);

export const autoAssign = asyncHandler(async function autoAssign(req, res) {
  const result = await autoAssignHousekeepingTasks(prisma, new Date());
  return success(res, result, result.assigned ? `Đã phân công ${result.assigned} việc` : "Không có việc nào cần phân công", 200);
}, options);
