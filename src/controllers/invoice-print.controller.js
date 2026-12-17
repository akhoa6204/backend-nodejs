import { getCustomerBookingInvoicePrint, getInvoicePrint } from "../services/invoice-print.service.js";
import { emailInvoice } from "../services/invoice-email.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const print = asyncHandler(async function print(req, res) {
  return success(res, await getInvoicePrint(req.params.invoiceId, { cashierId: req.user.id }), "OK", 200);
});

export const email = asyncHandler(async function email(req, res) {
  return success(res, await emailInvoice(req.params.invoiceId, req.body, { userId: req.user.id }), "Đã gửi hoá đơn qua email", 200);
});

export const customerBookingInvoice = asyncHandler(async function customerBookingInvoice(req, res) {
  return success(res, await getCustomerBookingInvoicePrint(req.user.id, req.params.id), "OK", 200);
});
