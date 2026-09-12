import { Router } from "express";
import { auth, requirePermission } from "../middleware/auth.js";
import * as invoiceController from "./admin-controller.js";
import * as customerInvoiceController from "./customer-controller.js";
import * as invoiceItemController from "./item-controller.js";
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
