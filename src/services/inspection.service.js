import { prisma } from "../config/prisma.js";
import { deleteCloudinaryImage, uploadInspectionPhoto } from "../integrations/cloudinary.js";
import { AppError } from "../utils/app-error.js";
import { recalculateInvoice } from "./invoice.service.js";
import { loadBookingPolicy } from "./booking/policy.service.js";

export const INSPECTION_CATEGORIES = Object.freeze(["MINIBAR", "EQUIPMENT", "LINEN", "BATHROOM", "LOST_FOUND"]);
export const INSPECTION_STATUSES = Object.freeze(["OK", "USED", "MISSING", "DAMAGED", "FOUND"]);
/** Statuses that cost the guest money when the line has a price. */
export const CHARGEABLE_STATUSES = Object.freeze(["USED", "MISSING", "DAMAGED"]);
export const MAX_INSPECTION_ITEMS = 60;
export const MAX_PHOTOS_PER_ITEM = 3;
const WAIVER_ROLES = new Set(["ADMIN", "MANAGER"]);

/** Fixed lines added after the minibar list when a checklist is started. */
export const DEFAULT_CHECKLIST = Object.freeze([
  ["EQUIPMENT", "TV và điều khiển"],
  ["EQUIPMENT", "Điều hoà"],
  ["EQUIPMENT", "Két sắt"],
  ["EQUIPMENT", "Máy sấy tóc"],
  ["LINEN", "Khăn tắm"],
  ["LINEN", "Ga, gối, chăn"],
  ["BATHROOM", "Vòi sen, bồn rửa"],
  ["BATHROOM", "Đồ dùng phòng tắm"],
  ["LOST_FOUND", "Đồ khách để quên"],
]);

const itemInclude = { photos: { orderBy: { id: "asc" } }, service: { select: { id: true, name: true, price: true, type: true } } };

const fail = (code, message, status = 400) => new AppError(code, message, status);

function positiveId(value, field) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw fail("INVALID_ID", `${field} must be a positive integer`);
  return id;
}

export function presentInspectionItem(item) {
  const unitPrice = item.service ? Number(item.service.price) : 0;
  const chargeable = CHARGEABLE_STATUSES.includes(item.status) && item.quantity > 0 && unitPrice > 0;
  return {
    id: item.id ?? null,
    category: item.category,
    label: item.label,
    status: item.status,
    quantity: item.quantity,
    note: item.note ?? null,
    service: item.service ? { id: item.service.id, name: item.service.name, type: item.service.type, price: unitPrice } : null,
    amount: chargeable ? unitPrice * item.quantity : 0,
    waived: Boolean(item.waived),
    charged: item.invoiceItemId != null,
    photos: (item.photos ?? []).map((photo) => ({ id: photo.id, url: photo.url })),
  };
}

function summarize(task, items, policy) {
  const lines = items.map(presentInspectionItem);
  const due = lines.filter((line) => line.amount > 0 && !line.waived);
  return {
    taskId: task.id,
    bookingId: task.bookingId,
    taskStatus: task.status,
    saved: items.some((item) => item.id != null),
    waiverRequiresApproval: policy.waiverRequiresApproval !== false,
    items: lines,
    totals: {
      charges: due.reduce((sum, line) => sum + line.amount, 0),
      pending: due.filter((line) => !line.charged).reduce((sum, line) => sum + line.amount, 0),
      waived: lines.filter((line) => line.amount > 0 && line.waived).reduce((sum, line) => sum + line.amount, 0),
      issues: lines.filter((line) => line.status !== "OK").length,
    },
  };
}

async function loadInspectionTask(client, rawId) {
  const id = positiveId(rawId, "id");
  const task = await client.housekeepingTask.findUnique({
    where: { id },
    select: { id: true, type: true, status: true, bookingId: true, roomId: true },
  });
  if (!task) throw fail("HOUSEKEEPING_TASK_NOT_FOUND", "Housekeeping task not found", 404);
  if (task.type !== "INSPECTION") throw fail("NOT_AN_INSPECTION", "Chỉ phiếu kiểm phòng mới có checklist");
  return task;
}

/** Unsaved template: active minibar items, then the fixed equipment, linen, bathroom and lost-item lines. */
export async function buildInspectionTemplate(client) {
  const minibar = await client.service.findMany({
    where: { type: "MINIBAR", isActive: true },
    orderBy: [{ name: "asc" }],
    select: { id: true, name: true, price: true, type: true },
  });
  return [
    ...minibar.map((service) => ({ id: null, category: "MINIBAR", label: service.name, status: "OK", quantity: 0, service, serviceId: service.id, photos: [] })),
    ...DEFAULT_CHECKLIST.map(([category, label]) => ({ id: null, category, label, status: "OK", quantity: 0, service: null, serviceId: null, photos: [] })),
  ];
}

export async function getInspection(rawId, { client = prisma } = {}) {
  const task = await loadInspectionTask(client, rawId);
  const policy = await loadBookingPolicy(client);
  const saved = await client.inspectionItem.findMany({ where: { taskId: task.id }, include: itemInclude, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
  return summarize(task, saved.length ? saved : await buildInspectionTemplate(client), policy);
}

export function parseInspectionItems(body = {}) {
  if (!Array.isArray(body.items) || !body.items.length) throw fail("ITEMS_REQUIRED", "Checklist cần ít nhất một mục");
  if (body.items.length > MAX_INSPECTION_ITEMS) throw fail("TOO_MANY_ITEMS", `Checklist có tối đa ${MAX_INSPECTION_ITEMS} mục`);
  return body.items.map((raw, index) => {
    const category = String(raw?.category ?? "");
    if (!INSPECTION_CATEGORIES.includes(category)) throw fail("INVALID_CATEGORY", `Nhóm không hợp lệ ở mục ${index + 1}`);
    const status = String(raw?.status ?? "OK");
    if (!INSPECTION_STATUSES.includes(status)) throw fail("INVALID_STATUS", `Trạng thái không hợp lệ ở mục ${index + 1}`);
    const label = typeof raw?.label === "string" ? raw.label.trim() : "";
    if (!label || label.length > 120) throw fail("INVALID_LABEL", `Tên mục ${index + 1} cần 1–120 ký tự`);
    const quantity = raw?.quantity == null ? 0 : Number(raw.quantity);
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 99) throw fail("INVALID_QUANTITY", `Số lượng ở mục ${index + 1} phải từ 0 đến 99`);
    if (CHARGEABLE_STATUSES.includes(status) && quantity === 0) throw fail("QUANTITY_REQUIRED", `Nhập số lượng cho mục "${label}"`);
    const note = raw?.note == null || raw.note === "" ? null : String(raw.note).trim().slice(0, 1000);
    const serviceId = raw?.serviceId == null || raw.serviceId === "" ? null : positiveId(raw.serviceId, "serviceId");
    const id = raw?.id == null ? null : positiveId(raw.id, "id");
    return { id, category, label, status, quantity, note, serviceId, sortOrder: index };
  });
}

/**
 * Saves the whole checklist. Lines already posted to the invoice are kept as they are;
 * other saved lines missing from the request are removed.
 */
export async function saveInspection(rawId, body, { client = prisma } = {}) {
  const items = parseInspectionItems(body);
  const task = await loadInspectionTask(client, rawId);
  const serviceIds = [...new Set(items.map((item) => item.serviceId).filter(Boolean))];
  if (serviceIds.length) {
    const found = await client.service.findMany({ where: { id: { in: serviceIds }, type: { in: ["MINIBAR", "COMPENSATION", "EXTRA_FEE", "SERVICE"] } }, select: { id: true } });
    if (found.length !== serviceIds.length) throw fail("SERVICE_NOT_FOUND", "Không tìm thấy mục giá đã chọn", 404);
  }
  await client.$transaction(async (tx) => {
    const existing = await tx.inspectionItem.findMany({ where: { taskId: task.id }, select: { id: true, invoiceItemId: true } });
    const byId = new Map(existing.map((item) => [item.id, item]));
    const keep = new Set();
    for (const item of items) {
      const { id, ...data } = item;
      const current = id == null ? null : byId.get(id);
      if (id != null && !current) throw fail("INSPECTION_ITEM_NOT_FOUND", "Inspection item not found", 404);
      if (current?.invoiceItemId != null) { keep.add(id); continue; }
      if (current) {
        await tx.inspectionItem.update({ where: { id }, data });
        keep.add(id);
      } else {
        await tx.inspectionItem.create({ data: { ...data, taskId: task.id } });
      }
    }
    const removable = existing.filter((item) => !keep.has(item.id) && item.invoiceItemId == null).map((item) => item.id);
    if (removable.length) await tx.inspectionItem.deleteMany({ where: { id: { in: removable } } });
  });
  return getInspection(task.id, { client });
}

/** Waive or restore a line's charge. Managers only when the booking policy requires approval. */
export async function setInspectionWaiver(rawId, rawItemId, body, { client = prisma, user } = {}) {
  const task = await loadInspectionTask(client, rawId);
  const itemId = positiveId(rawItemId, "itemId");
  if (typeof body?.waived !== "boolean") throw fail("INVALID_WAIVED", "waived must be true or false");
  const policy = await loadBookingPolicy(client);
  if (policy.waiverRequiresApproval !== false && !WAIVER_ROLES.has(user?.roleName))
    throw fail("WAIVER_APPROVAL_REQUIRED", "Chỉ quản lý được miễn phí mục này", 403);
  const item = await client.inspectionItem.findFirst({ where: { id: itemId, taskId: task.id }, select: { id: true, invoiceItemId: true } });
  if (!item) throw fail("INSPECTION_ITEM_NOT_FOUND", "Inspection item not found", 404);
  if (item.invoiceItemId != null) throw fail("ALREADY_CHARGED", "Mục đã cộng vào hoá đơn, hãy xoá dòng trên hoá đơn trước");
  await client.inspectionItem.update({
    where: { id: itemId },
    data: { waived: body.waived, waivedById: body.waived ? Number(user?.id) || null : null },
  });
  return getInspection(task.id, { client });
}

/** Posts every unpaid, not waived charge to the booking's invoice (minibar, missing or damaged items). */
export async function chargeInspection(rawId, { client = prisma } = {}) {
  const task = await loadInspectionTask(client, rawId);
  if (!task.bookingId) throw fail("BOOKING_REQUIRED", "Phiếu kiểm phòng không gắn với đặt phòng");
  await client.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${task.bookingId} FOR UPDATE`;
    const booking = await tx.booking.findUnique({ where: { id: task.bookingId }, select: { status: true, invoice: { select: { id: true, status: true } } } });
    if (booking?.status !== "CHECKED_IN") throw fail("INVALID_BOOKING_STATUS", "Chỉ cộng phí khi khách đang ở");
    if (!booking.invoice) throw fail("INVOICE_NOT_FOUND", "Invoice not found", 404);
    const items = await tx.inspectionItem.findMany({
      where: { taskId: task.id, invoiceItemId: null, waived: false, status: { in: [...CHARGEABLE_STATUSES] }, quantity: { gt: 0 }, serviceId: { not: null } },
      include: { service: true },
    });
    const due = items.filter((item) => Number(item.service?.price) > 0);
    if (!due.length) throw fail("NOTHING_TO_CHARGE", "Không có khoản nào cần cộng vào hoá đơn");
    for (const item of due) {
      const invoiceItem = await tx.invoiceItem.create({
        data: {
          invoiceId: booking.invoice.id,
          type: "SERVICE",
          serviceId: item.serviceId,
          description: `Kiểm phòng: ${item.label}`,
          quantity: item.quantity,
          unitPrice: item.service.price,
          totalPrice: item.service.price.times(item.quantity),
          taxExempt: item.service.type === "COMPENSATION",
        },
      });
      await tx.inspectionItem.update({ where: { id: item.id }, data: { invoiceItemId: invoiceItem.id } });
    }
    await recalculateInvoice(tx, booking.invoice.id);
  });
  return getInspection(task.id, { client });
}

export async function addInspectionPhotos(rawId, rawItemId, files = [], { client = prisma, upload = uploadInspectionPhoto } = {}) {
  const task = await loadInspectionTask(client, rawId);
  const itemId = positiveId(rawItemId, "itemId");
  if (!files.length) throw fail("PHOTO_REQUIRED", "Chọn ít nhất một ảnh");
  const item = await client.inspectionItem.findFirst({ where: { id: itemId, taskId: task.id }, include: { photos: true } });
  if (!item) throw fail("INSPECTION_ITEM_NOT_FOUND", "Lưu checklist trước khi thêm ảnh", 404);
  if (item.photos.length + files.length > MAX_PHOTOS_PER_ITEM)
    throw fail("TOO_MANY_PHOTOS", `Mỗi mục có tối đa ${MAX_PHOTOS_PER_ITEM} ảnh`);
  const uploaded = [];
  try {
    for (const file of files) uploaded.push(await upload(file));
  } catch (error) {
    await Promise.allSettled(uploaded.map((photo) => deleteCloudinaryImage(photo.publicId)));
    throw new AppError("PHOTO_UPLOAD_FAILED", "Không tải được ảnh lên, vui lòng thử lại", 502, { cause: error, expose: true });
  }
  await client.inspectionPhoto.createMany({ data: uploaded.map((photo) => ({ itemId, url: photo.url, publicId: photo.publicId })) });
  return getInspection(task.id, { client });
}

export async function removeInspectionPhoto(rawId, rawItemId, rawPhotoId, { client = prisma, destroy = deleteCloudinaryImage } = {}) {
  const task = await loadInspectionTask(client, rawId);
  const itemId = positiveId(rawItemId, "itemId");
  const photoId = positiveId(rawPhotoId, "photoId");
  const photo = await client.inspectionPhoto.findFirst({ where: { id: photoId, itemId, item: { taskId: task.id } } });
  if (!photo) throw fail("PHOTO_NOT_FOUND", "Photo not found", 404);
  await client.inspectionPhoto.delete({ where: { id: photoId } });
  await destroy(photo.publicId).catch(() => {});
  return getInspection(task.id, { client });
}
