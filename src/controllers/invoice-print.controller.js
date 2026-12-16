import { getInvoicePrint } from "../services/invoice-print.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const print = asyncHandler(async function print(req, res) {
  return success(res, await getInvoicePrint(req.params.invoiceId, { cashierId: req.user.id }), "OK", 200);
});
