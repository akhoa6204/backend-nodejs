import { getCustomerInvoice } from "../services/invoice.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

export const getById = asyncHandler(async function getById(req, res) {
  return success(res, await getCustomerInvoice(req.user.id, req.params.id), "OK", 200);
});
