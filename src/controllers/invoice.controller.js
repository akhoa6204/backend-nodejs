import { bad, success } from "../utils/response.js";
import { prisma } from "../config/prisma.js";
import baseLogger from "../utils/logger.js";
import { INVOICE_DETAIL_SELECT, presentInvoice } from "../contracts/invoice.contract.js";

const logger = baseLogger.child({
  module: "InvoiceController",
});

export async function getById(req, res) {
  try {
    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return bad(res, "Invoice id must be a positive integer", 400);
    }

    const invoice = await prisma.invoice.findFirst({
      where: {
        id,
        booking: {
          customer: {
            userId: Number(req.user.id),
          },
        },
      },
      select: INVOICE_DETAIL_SELECT,
    });

    if (!invoice) {
      return bad(res, "Invoice not found", 404);
    }

    return success(res, presentInvoice(invoice), "OK", 200);
  } catch (e) {
    logger.error(
      {
        err: e,
        userId: req.user?.id,
        invoiceId: req.params?.id,
      },
      "Get customer invoice failed",
    );

    return bad(res, "Có lỗi xảy ra", 500);
  }
}
