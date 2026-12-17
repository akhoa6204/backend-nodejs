import { Router } from "express";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";
import * as invoiceController from "../controllers/invoice-admin.controller.js";
import * as customerInvoiceController from "../controllers/invoice.controller.js";
import * as invoiceItemController from "../controllers/invoice-item.controller.js";
import * as invoicePrintController from "../controllers/invoice-print.controller.js";
export const invoiceRoutes = Router();

invoiceRoutes.get(
  "/:id",
  auth(true),
  requirePermission("INVOICE_READ"),
  invoiceController.getById,
);

export const customerInvoiceRoutes = Router();

customerInvoiceRoutes.get("/:id", auth(true), customerInvoiceController.getById);

export const staffInvoiceRoutes = Router();

/** Print-ready invoice: hotel header, guest, stay, lines and totals. */
staffInvoiceRoutes.get(
  "/:invoiceId/print",
  auth(true),
  requirePermission("INVOICE_READ"),
  invoicePrintController.print,
);

/** Email the invoice to the guest (or to the address in the body). */
staffInvoiceRoutes.post(
  "/:invoiceId/email",
  auth(true),
  requirePermission("INVOICE_READ"),
  invoicePrintController.email,
);

staffInvoiceRoutes.post(
  "/:invoiceId/invoice-items",
  auth(true),
  requirePermission("INVOICE_ITEM_CREATE"),
  invoiceItemController.create,
);

staffInvoiceRoutes.patch(
  "/invoice-items/:itemId",
  auth(true),
  requirePermission("INVOICE_ITEM_UPDATE"),
  invoiceItemController.update,
);

staffInvoiceRoutes.delete(
  "/invoice-items/:itemId",
  auth(true),
  requirePermission("INVOICE_ITEM_DELETE"),
  invoiceItemController.remove,
);
