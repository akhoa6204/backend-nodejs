import { prisma } from "../config/prisma.js";
import { success, bad } from "../utils/response.js";
import baseLogger from "../utils/logger.js";
import { INVOICE_DETAIL_SELECT, presentInvoice } from "../contracts/invoice.contract.js";

const logger = baseLogger.child({
  module: "AdminInvoiceController",
});

export async function getById(req, res) {
  try {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return bad(res, "Invoice id must be a positive integer", 400);
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id },
      select: INVOICE_DETAIL_SELECT,
    });

    if (!invoice) {
      return bad(res, "Invoice không tồn tại", 404);
    }

    return success(res, presentInvoice(invoice), "OK", 200);
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        invoiceId: req.params?.id,
      },
      "Get invoice failed",
    );

    return bad(res, "Có lỗi xảy ra", 500);
  }
}
