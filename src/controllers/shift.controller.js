import { prisma } from "../config/prisma.js";
import { success, bad } from "../utils/response.js";
import { buildOffsetMeta } from "../utils/pagination.js";
import baseLogger from "../utils/logger.js";
import {
  parseShiftDateRange,
  parseShiftScheduleQuery,
  presentShiftDefinition,
  shiftReadError,
} from "../contracts/shift.contract.js";
import {
  createShiftAssignment,
  deleteShiftAssignment,
  parseShiftAssignmentCreate,
  parseShiftAssignmentId,
  ShiftAssignmentError,
} from "../services/shift.service.js";
import {
  confirmShiftImport,
  parseImportRequest,
  parseShiftWorkbook,
  ShiftImportError,
  validateShiftImportRows,
} from "../services/shift-import.service.js";
import { listOwnStaffSchedule, listStaffSchedulePage } from "../services/shift-query.service.js";

const logger = baseLogger.child({
  module: "ShiftAssignmentController",
});

function readFailure(req, res, error, operation) {
  const mapped = shiftReadError(error);
  if (mapped.status >= 500) logger.error({ err: error, userId: req.user?.id }, `${operation} failed`);
  return bad(res, mapped.message, mapped.status);
}

export async function list(req, res) {
  try {
    const input = parseShiftScheduleQuery(req.query);
    const { items, total } = await listStaffSchedulePage(prisma, input);
    return success(
      res,
      items,
      "OK",
      200,
      buildOffsetMeta({ page: input.page, limit: input.limit, total, pageBase: 0 }),
    );
  } catch (error) {
    return readFailure(req, res, error, "List shift assignments");
  }
}

export async function listMine(req, res) {
  try {
    const { startDate, endDate } = parseShiftDateRange(req.query);
    const schedule = await listOwnStaffSchedule(prisma, {
      userId: Number(req.user.id),
      startDate,
      endDate,
    });
    if (!schedule) return bad(res, "Staff not found", 404);
    return success(res, schedule, "OK", 200);
  } catch (error) {
    return readFailure(req, res, error, "List own shift assignments");
  }
}

export async function create(req, res) {
  try {
    const input = parseShiftAssignmentCreate(req.body);
    const created = await createShiftAssignment(input);
    return success(res, created, "Shift assignment created successfully", 201);
  } catch (error) {
    if (error instanceof ShiftAssignmentError) return bad(res, error.message, error.status);
    logger.error({ err: error, userId: req.user?.id }, "Create shift assignment failed");
    return bad(res, "Có lỗi xảy ra", 500);
  }
}

export async function remove(req, res) {
  try {
    const assignmentId = parseShiftAssignmentId(req.params.assignmentId ?? req.params.id);
    await deleteShiftAssignment(assignmentId);
    return success(res, null, "OK", 200);
  } catch (error) {
    if (error instanceof ShiftAssignmentError) return bad(res, error.message, error.status);
    logger.error({ err: error, userId: req.user?.id, assignmentId: req.params?.assignmentId ?? req.params?.id }, "Delete shift assignment failed");
    return bad(res, "Có lỗi xảy ra", 500);
  }
}

export async function previewImport(req, res) {
  try {
    const rows = req.is("multipart/form-data")
      ? await parseShiftWorkbook(req.file)
      : parseImportRequest(req.body);
    const result = await validateShiftImportRows(rows);
    return success(res, result.preview, "OK", 200);
  } catch (error) {
    if (error instanceof ShiftImportError) return bad(res, error.message, error.status);
    logger.error({ err: error, userId: req.user?.id }, "Preview shift import failed");
    return bad(res, "Internal server error", 500);
  }
}

export async function confirmImport(req, res) {
  try {
    const rows = parseImportRequest(req.body);
    const result = await confirmShiftImport(rows);
    return success(res, result, "Shift assignments imported successfully", 200);
  } catch (error) {
    if (error instanceof ShiftImportError || error instanceof ShiftAssignmentError) {
      return bad(res, error.message, error.status);
    }
    logger.error({ err: error, userId: req.user?.id }, "Confirm shift import failed");
    return bad(res, "Internal server error", 500);
  }
}

export async function listShift(req, res) {
  try {
    const shifts = await prisma.shift.findMany({
        select: {
          id: true,
          code: true,
          name: true,
          startTime: true,
          endTime: true,
        },

        orderBy: { id: "asc" },
      });
    return success(res, shifts.map(presentShiftDefinition), "OK", 200);
  } catch (error) {
    return readFailure(req, res, error, "List shift definitions");
  }
}
