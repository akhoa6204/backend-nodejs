import { Router } from "express";
import * as CashierController from "../controllers/cashier.controller.js";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";

/** /api/staff/cashier: the cashier desk (day totals, debts, cash count, VAT invoices). */
export const cashierRouter = Router();
cashierRouter.get("/", auth(true), requirePermission("PAYMENT_READ"), CashierController.day);
cashierRouter.get("/lookup", auth(true), requirePermission("PAYMENT_READ"), CashierController.lookup);
cashierRouter.post("/shift-close", auth(true), requirePermission("PAYMENT_UPDATE"), CashierController.closeShift);
cashierRouter.post("/e-invoices", auth(true), requirePermission("INVOICE_UPDATE"), CashierController.issueEInvoice);
