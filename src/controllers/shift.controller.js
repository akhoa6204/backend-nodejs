import { prisma } from "../config/prisma.js";
import { parseShiftDateRange, parseShiftScheduleQuery } from "../validators/shift.validator.js";
import {
  confirmShiftImport,
  parseImportRequest,
  parseShiftWorkbook,
  validateShiftImportRows,
} from "../services/shift-import.service.js";
import {
  getOwnStaffScheduleOrThrow,
  listShiftDefinitions,
  listStaffSchedulePage,
} from "../services/shift-query.service.js";
import {
  createShiftAssignment,
  deleteShiftAssignment,
  parseShiftAssignmentCreate,
  parseShiftAssignmentId,
} from "../services/shift.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { buildOffsetMeta } from "../utils/pagination.js";
import { success } from "../utils/response.js";

export const list = asyncHandler(async function list(req, res) {
  const input = parseShiftScheduleQuery(req.query);
  const { items, total } = await listStaffSchedulePage(prisma, input);
  return success(
    res,
    items,
    "OK",
    200,
    buildOffsetMeta({ page: input.page, limit: input.limit, total, pageBase: 0 }),
  );
});

export const listMine = asyncHandler(async function listMine(req, res) {
  const { startDate, endDate } = parseShiftDateRange(req.query);
  const schedule = await getOwnStaffScheduleOrThrow(prisma, {
    userId: Number(req.user.id),
    startDate,
    endDate,
  });
  return success(res, schedule, "OK", 200);
});

export const create = asyncHandler(async function create(req, res) {
  const created = await createShiftAssignment(parseShiftAssignmentCreate(req.body));
  return success(res, created, "Shift assignment created successfully", 201);
});

export const remove = asyncHandler(async function remove(req, res) {
  await deleteShiftAssignment(parseShiftAssignmentId(req.params.assignmentId ?? req.params.id));
  return success(res, null, "OK", 200);
});

export const previewImport = asyncHandler(async function previewImport(req, res) {
  const rows = req.is("multipart/form-data")
    ? await parseShiftWorkbook(req.file)
    : parseImportRequest(req.body);
  const result = await validateShiftImportRows(rows);
  return success(res, result.preview, "OK", 200);
});

export const confirmImport = asyncHandler(async function confirmImport(req, res) {
  const result = await confirmShiftImport(parseImportRequest(req.body));
  return success(res, result, "Shift assignments imported successfully", 200);
});

export const listShift = asyncHandler(async function listShift(req, res) {
  return success(res, await listShiftDefinitions(prisma), "OK", 200);
});
