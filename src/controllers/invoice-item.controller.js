import { prisma } from "../config/prisma.js";
import { bad, success } from "../utils/response.js";
import { presentInvoice } from "../contracts/invoice.contract.js";
import {
  createInvoiceItem,
  deleteInvoiceItem,
  mapInvoiceItemError,
  updateInvoiceItemQuantity,
} from "../services/invoice-item.service.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({ module: "StaffInvoiceItemController" });

async function respond(res, operation) {
  const invoice = await operation();
  return success(res, presentInvoice(invoice), "OK", 200);
}

function fail(req, res, error) {
  const mapped = mapInvoiceItemError(error);
  if (mapped.status >= 500) {
    logger.error({
      err: error,
      invoiceId: req.params?.invoiceId,
      itemId: req.params?.itemId,
      userId: req.user?.id,
    }, "Invoice item mutation failed");
  }
  return bad(res, mapped.message, mapped.status);
}

export async function create(req, res) {
  try {
    return await respond(res, () => createInvoiceItem(prisma, {
      invoiceId: req.params.invoiceId,
      serviceId: req.body?.serviceId,
    }));
  } catch (error) {
    return fail(req, res, error);
  }
}

export async function update(req, res) {
  try {
    return await respond(res, () => updateInvoiceItemQuantity(prisma, {
      itemId: req.params.itemId,
      quantity: req.body?.quantity,
    }));
  } catch (error) {
    return fail(req, res, error);
  }
}

export async function remove(req, res) {
  try {
    return await respond(res, () => deleteInvoiceItem(prisma, {
      itemId: req.params.itemId,
    }));
  } catch (error) {
    return fail(req, res, error);
  }
}
