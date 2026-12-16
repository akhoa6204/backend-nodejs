import * as maintenanceService from "../services/maintenance.service.js";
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
