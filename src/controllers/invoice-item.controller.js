import { prisma } from "../config/prisma.js";
import { presentInvoice } from "../presenters/invoice.presenter.js";
import {
  createInvoiceItem,
  deleteInvoiceItem,
  mapInvoiceItemError,
  updateInvoiceItemQuantity,
} from "../services/invoice-item.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

const options = { mapError: mapInvoiceItemError };

export const create = asyncHandler(async function create(req, res) {
  const invoice = await createInvoiceItem(prisma, {
    invoiceId: req.params.invoiceId,
    serviceId: req.body?.serviceId,
  });
  return success(res, presentInvoice(invoice), "OK", 200);
}, options);

export const update = asyncHandler(async function update(req, res) {
  const invoice = await updateInvoiceItemQuantity(prisma, {
    itemId: req.params.itemId,
    quantity: req.body?.quantity,
  });
  return success(res, presentInvoice(invoice), "OK", 200);
}, options);

export const remove = asyncHandler(async function remove(req, res) {
  const invoice = await deleteInvoiceItem(prisma, { itemId: req.params.itemId });
  return success(res, presentInvoice(invoice), "OK", 200);
}, options);
