import { prisma } from "../config/prisma.js";
import { deleteCloudinaryImage, uploadMaintenancePhoto } from "../integrations/cloudinary.js";
import { maintenanceInclude, presentMaintenanceTicket } from "../presenters/maintenance.presenter.js";
import { AppError } from "../utils/app-error.js";
import { parseMaintenanceId } from "../validators/maintenance.validator.js";

export const MAX_PHOTOS_PER_TICKET = 10;

async function loadTicket(client, id) {
  const ticket = await client.maintenanceTicket.findUnique({ where: { id }, include: maintenanceInclude });
  if (!ticket) throw new AppError("MAINTENANCE_NOT_FOUND", "Maintenance ticket not found", 404);
  return ticket;
}

/** Attach up to 5 photos per upload, 10 per ticket. */
export async function addMaintenancePhotos(rawId, files = [], { client = prisma, upload = uploadMaintenancePhoto } = {}) {
  const id = parseMaintenanceId(rawId);
  if (!files.length) throw new AppError("PHOTO_REQUIRED", "Chọn ít nhất một ảnh", 400);
  const ticket = await loadTicket(client, id);
  if (ticket.photos.length + files.length > MAX_PHOTOS_PER_TICKET)
    throw new AppError("TOO_MANY_PHOTOS", `Mỗi phiếu có tối đa ${MAX_PHOTOS_PER_TICKET} ảnh`, 400);
  const uploaded = [];
  try {
    for (const file of files) uploaded.push(await upload(file));
  } catch (error) {
    await Promise.allSettled(uploaded.map((photo) => deleteCloudinaryImage(photo.publicId)));
    throw new AppError("PHOTO_UPLOAD_FAILED", "Không tải được ảnh lên, vui lòng thử lại", 502, { cause: error, expose: true });
  }
  await client.maintenancePhoto.createMany({ data: uploaded.map((photo) => ({ ticketId: id, url: photo.url, publicId: photo.publicId })) });
  return presentMaintenanceTicket(await loadTicket(client, id));
}

export async function removeMaintenancePhoto(rawId, rawPhotoId, { client = prisma, destroy = deleteCloudinaryImage } = {}) {
  const id = parseMaintenanceId(rawId);
  const photoId = parseMaintenanceId(rawPhotoId);
  const photo = await client.maintenancePhoto.findFirst({ where: { id: photoId, ticketId: id } });
  if (!photo) throw new AppError("PHOTO_NOT_FOUND", "Photo not found", 404);
  await client.maintenancePhoto.delete({ where: { id: photoId } });
  await destroy(photo.publicId).catch(() => {});
  return presentMaintenanceTicket(await loadTicket(client, id));
}
