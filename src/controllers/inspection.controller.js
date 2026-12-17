import {
  addInspectionPhotos,
  chargeInspection,
  getInspection,
  removeInspectionPhoto,
  saveInspection,
  setInspectionWaiver,
} from "../services/inspection.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const get = asyncHandler(async function get(req, res) {
  return success(res, await getInspection(req.params.id), "OK", 200);
});

export const save = asyncHandler(async function save(req, res) {
  return success(res, await saveInspection(req.params.id, req.body), "Đã lưu checklist kiểm phòng", 200);
});

export const waive = asyncHandler(async function waive(req, res) {
  return success(res, await setInspectionWaiver(req.params.id, req.params.itemId, req.body, { user: req.user }), "OK", 200);
});

export const charge = asyncHandler(async function charge(req, res) {
  return success(res, await chargeInspection(req.params.id), "Đã cộng phí kiểm phòng vào hoá đơn", 200);
});

export const addPhotos = asyncHandler(async function addPhotos(req, res) {
  return success(res, await addInspectionPhotos(req.params.id, req.params.itemId, req.files ?? []), "Đã thêm ảnh", 201);
});

export const removePhoto = asyncHandler(async function removePhoto(req, res) {
  return success(res, await removeInspectionPhoto(req.params.id, req.params.itemId, req.params.photoId), "Đã xoá ảnh", 200);
});
