import * as maintenanceService from "../services/maintenance.service.js";
import * as maintenanceMediaService from "../services/maintenance-media.service.js";
import * as maintenanceScheduleService from "../services/maintenance-schedule.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const list = asyncHandler(async function list(req, res) {
  const { items, pagination } = await maintenanceService.listMaintenanceTickets(req.query);
  return success(res, items, "OK", 200, pagination);
});

export const summary = asyncHandler(async function summary(req, res) {
  return success(res, await maintenanceService.getMaintenanceSummary(), "OK", 200);
});

export const create = asyncHandler(async function create(req, res) {
  const ticket = await maintenanceService.createMaintenanceTicket(req.body, { userId: req.user?.id });
  return success(res, ticket, "Maintenance ticket created", 201);
});

export const update = asyncHandler(async function update(req, res) {
  return success(res, await maintenanceService.updateMaintenanceTicket(req.params.id, req.body), "Maintenance ticket updated", 200);
});

export const reopenRoom = asyncHandler(async function reopenRoom(req, res) {
  return success(res, await maintenanceService.reopenMaintenanceRoom(req.params.id, req.body), "Room is back on sale", 200);
});

export const addPhotos = asyncHandler(async function addPhotos(req, res) {
  return success(res, await maintenanceMediaService.addMaintenancePhotos(req.params.id, req.files ?? []), "Photos added", 201);
});

export const removePhoto = asyncHandler(async function removePhoto(req, res) {
  return success(res, await maintenanceMediaService.removeMaintenancePhoto(req.params.id, req.params.photoId), "Photo removed", 200);
});

export const listSchedules = asyncHandler(async function listSchedules(req, res) {
  return success(res, await maintenanceScheduleService.listMaintenanceSchedules(), "OK", 200);
});

export const createSchedule = asyncHandler(async function createSchedule(req, res) {
  const schedule = await maintenanceScheduleService.createMaintenanceSchedule(req.body, { userId: req.user?.id });
  return success(res, schedule, "Maintenance schedule created", 201);
});

export const updateSchedule = asyncHandler(async function updateSchedule(req, res) {
  return success(res, await maintenanceScheduleService.updateMaintenanceSchedule(req.params.id, req.body), "Maintenance schedule updated", 200);
});
