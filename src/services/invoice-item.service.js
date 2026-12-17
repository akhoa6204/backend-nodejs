import { Prisma } from "@prisma/client";
import { INVOICE_DETAIL_SELECT } from "../presenters/invoice.presenter.js";
import { recalculateInvoice, toMoney } from "./invoice.service.js";

const MUTABLE_ITEM_TYPES = new Set(["SERVICE", "FEE"]);
const SERVICE_ITEM_TYPES = Object.freeze({ SERVICE: "SERVICE", EXTRA_FEE: "FEE", MINIBAR: "SERVICE", COMPENSATION: "FEE" });
/** Damage compensation is not a sale, so no service charge or VAT is added. */
const TAX_EXEMPT_SERVICE_TYPES = new Set(["COMPENSATION"]);

export class InvoiceItemDomainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "InvoiceItemDomainError";
    this.code = code;
  }
}

export function parsePositiveId(value, field) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new InvoiceItemDomainError("INVALID_ID", `${field} must be a positive integer`);
  return id;
}

export function parseQuantity(value) {
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity <= 0)
    throw new InvoiceItemDomainError("INVALID_QUANTITY", "quantity must be a positive integer");
  return quantity;
}

function ensureMutableInvoice(invoice) {
  if (!invoice) throw new InvoiceItemDomainError("INVOICE_NOT_FOUND", "Invoice not found");
  if (["DONE", "CANCELLED"].includes(invoice.status))
    throw new InvoiceItemDomainError("INVOICE_TERMINAL", "Terminal Invoice items cannot be changed");
}

function ensureMutableItem(item) {
  if (!item) throw new InvoiceItemDomainError("INVOICE_ITEM_NOT_FOUND", "Invoice item not found");
  if (!MUTABLE_ITEM_TYPES.has(item.type))
    throw new InvoiceItemDomainError("INVOICE_ITEM_PROTECTED", `${item.type} Invoice items cannot be changed`);
}

async function locateInvoice(client, invoiceId) {
  const invoice = await client.invoice.findUnique({
    where: { id: invoiceId },
    select: { id: true, bookingId: true },
  });
  if (!invoice) throw new InvoiceItemDomainError("INVOICE_NOT_FOUND", "Invoice not found");
  return { invoiceId: invoice.id, bookingId: invoice.bookingId };
}

async function locateItem(client, itemId) {
  const item = await client.invoiceItem.findUnique({
    where: { id: itemId },
    select: { id: true, invoiceId: true, invoice: { select: { bookingId: true } } },
  });
  if (!item) throw new InvoiceItemDomainError("INVOICE_ITEM_NOT_FOUND", "Invoice item not found");
  return { itemId: item.id, invoiceId: item.invoiceId, bookingId: item.invoice.bookingId };
}

async function lockInvoiceScope(tx, { bookingId, invoiceId }) {
  const bookingRows = await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${bookingId} FOR UPDATE`;
  if (!bookingRows.length) throw new InvoiceItemDomainError("BOOKING_NOT_FOUND", "Booking not found");
  const invoiceRows = await tx.$queryRaw`SELECT id FROM Invoice WHERE id = ${invoiceId} FOR UPDATE`;
  if (!invoiceRows.length) throw new InvoiceItemDomainError("INVOICE_NOT_FOUND", "Invoice not found");
  const invoice = await tx.invoice.findUnique({
    where: { id: invoiceId },
    select: { id: true, status: true },
  });
  ensureMutableInvoice(invoice);
  return invoice;
}

async function lockItem(tx, itemId) {
  const rows = await tx.$queryRaw`SELECT id FROM InvoiceItem WHERE id = ${itemId} FOR UPDATE`;
  if (!rows.length) throw new InvoiceItemDomainError("INVOICE_ITEM_NOT_FOUND", "Invoice item not found");
  const item = await tx.invoiceItem.findUnique({ where: { id: itemId } });
  ensureMutableItem(item);
  return item;
}

async function lockService(tx, serviceId) {
  const rows = await tx.$queryRaw`SELECT id FROM Service WHERE id = ${serviceId} FOR UPDATE`;
  if (!rows.length) throw new InvoiceItemDomainError("SERVICE_NOT_FOUND", "Service not found");
}

async function loadService(tx, serviceId, { alreadyLocked = false } = {}) {
  if (!alreadyLocked) await lockService(tx, serviceId);
  const service = await tx.service.findUnique({ where: { id: serviceId } });
  if (!service) throw new InvoiceItemDomainError("SERVICE_NOT_FOUND", "Service not found");
  if (!service.isActive) throw new InvoiceItemDomainError("SERVICE_INACTIVE", "Service is inactive");
  const type = SERVICE_ITEM_TYPES[service.type];
  if (!type) throw new InvoiceItemDomainError("SERVICE_TYPE_UNSUPPORTED", "Service type is unsupported");
  return { service, type };
}

async function finish(tx, invoiceId) {
  await recalculateInvoice(tx, invoiceId);
  return tx.invoice.findUnique({ where: { id: invoiceId }, select: INVOICE_DETAIL_SELECT });
}

async function addService(tx, invoiceId, serviceId) {
  const { service, type } = await loadService(tx, serviceId);
  const existing = await tx.invoiceItem.findFirst({
    where: { invoiceId, serviceId, type },
  });
  const unitPrice = toMoney(service.price, "service.price");
  if (existing) {
    const quantity = existing.quantity + 1;
    await tx.invoiceItem.update({
      where: { id: existing.id },
      data: { quantity, totalPrice: toMoney(existing.unitPrice).times(quantity) },
    });
  } else {
    await tx.invoiceItem.create({
      data: {
        invoiceId, serviceId, type, description: service.name, quantity: 1,
        unitPrice, totalPrice: unitPrice,
        taxExempt: TAX_EXEMPT_SERVICE_TYPES.has(service.type),
      },
    });
  }
}

export async function createInvoiceItem(client, { invoiceId: invoiceIdValue, serviceId: serviceIdValue }) {
  const invoiceId = parsePositiveId(invoiceIdValue, "invoiceId");
  const serviceId = parsePositiveId(serviceIdValue, "serviceId");
  const locator = await locateInvoice(client, invoiceId);
  return client.$transaction(async (tx) => {
    await lockInvoiceScope(tx, locator);
    await addService(tx, invoiceId, serviceId);
    return finish(tx, invoiceId);
  }, { isolationLevel: "ReadCommitted" });
}

export async function updateInvoiceItemQuantity(client, { itemId: itemIdValue, quantity: quantityValue }) {
  const itemId = parsePositiveId(itemIdValue, "itemId");
  const quantity = parseQuantity(quantityValue);
  const locator = await locateItem(client, itemId);
  return client.$transaction(async (tx) => {
    await lockInvoiceScope(tx, locator);
    const item = await lockItem(tx, itemId);
    await tx.invoiceItem.update({
      where: { id: itemId },
      data: { quantity, totalPrice: toMoney(item.unitPrice).times(quantity) },
    });
    return finish(tx, locator.invoiceId);
  }, { isolationLevel: "ReadCommitted" });
}

export async function deleteInvoiceItem(client, { itemId: itemIdValue }) {
  const itemId = parsePositiveId(itemIdValue, "itemId");
  const locator = await locateItem(client, itemId);
  return client.$transaction(async (tx) => {
    await lockInvoiceScope(tx, locator);
    await lockItem(tx, itemId);
    await tx.invoiceItem.delete({ where: { id: itemId } });
    return finish(tx, locator.invoiceId);
  }, { isolationLevel: "ReadCommitted" });
}

export function mapInvoiceItemError(error) {
  if (error instanceof InvoiceItemDomainError) {
    if (["INVOICE_NOT_FOUND", "INVOICE_ITEM_NOT_FOUND", "BOOKING_NOT_FOUND", "SERVICE_NOT_FOUND"].includes(error.code))
      return { status: 404, message: error.message };
    if (["INVOICE_TERMINAL", "INVOICE_ITEM_PROTECTED", "SERVICE_INACTIVE"].includes(error.code))
      return { status: 409, message: error.message };
    return { status: 400, message: error.message };
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025")
    return { status: 404, message: "Invoice item not found" };
  return { status: 500, message: "Internal server error" };
}
