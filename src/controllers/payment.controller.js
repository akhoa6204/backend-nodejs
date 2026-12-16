import { prisma } from "../config/prisma.js";
import {
  assertSePayTransferCheckoutEligible,
  buildSePayBankTransferCheckout,
  PaymentInitiationError,
} from "../services/payment/initiation.service.js";
import { bad, success } from "../utils/response.js";
import baseLogger from "../utils/logger.js";
import { paymentExpiresAt } from "../services/payment/expiration.service.js";
import {
  PAYMENT_DETAIL_SELECT,
  parsePaymentId,
  presentPayment,
} from "../contracts/payment.contract.js";

const logger = baseLogger.child({
  module: "PaymentController",
});

export async function create(req, res) {
  try {
    const {
      invoiceId,
      type = "DEPOSIT",
      amount = 150000,
      method = "TRANSFER",
    } = req.body || {};

    if (!invoiceId) {
      return bad(res, "Thiếu thông tin ID", 400);
    }

    if (type !== "DEPOSIT") {
      return bad(res, "Loại thanh toán không hợp lệ", 400);
    }

    if (method !== "TRANSFER") {
      return bad(res, "Loại thanh toán không hợp lệ", 400);
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id: Number(invoiceId) },
      select: { id: true },
    });

    if (!invoice) {
      return bad(res, "Không tồn tại hóa đơn", 400);
    }

    const existedPayment = await prisma.payment.findFirst({
      where: {
        invoiceId: invoice.id,
        type: "DEPOSIT",
        status: "SUCCESS",
      },
    });

    if (existedPayment) {
      return bad(res, "Đã đặt cọc cho đơn đặt phòng này", 400);
    }

    const data = {
      invoiceId: Number(invoiceId),
      type,
      amount: Number(amount),
      method,
      expiredAt: paymentExpiresAt({ type }),
    };

    const payment = await prisma.payment.create({
      data,
      select: { id: true },
    });

    return success(
      res,
      { paymentId: payment.id },
      "Payment created successfully",
      201,
    );
  } catch (e) {
    logger.error(
      {
        err: e,
        userId: req.user?.id,
        invoiceId: req.body?.invoiceId,
      },
      "Create payment failed",
    );

    return bad(res, "Có lỗi xảy ra", 500);
  }
}

export async function getById(req, res) {
  try {
    const paymentId = parsePaymentId(req.params.id);
    const payment = await prisma.payment.findFirst({
      where: {
        id: paymentId,
        invoice: {
          booking: {
            customer: {
              is: { userId: Number(req.user.id) },
            },
          },
        },
      },
      select: PAYMENT_DETAIL_SELECT,
    });

    if (!payment) return bad(res, "Payment not found", 404);
    return success(res, presentPayment(payment), "OK", 200);
  } catch (error) {
    if (error?.code === "INVALID_ID") {
      return bad(res, "Payment id must be a positive integer", 400);
    }
    logger.error(
      { err: error, userId: req.user?.id, paymentId: req.params?.id },
      "Get customer Payment failed",
    );
    return bad(res, "Có lỗi xảy ra", 500);
  }
}

export async function createCheckoutLink(req, res) {
  try {
    const paymentId = Number(req.params.id);

    if (!Number.isSafeInteger(paymentId) || paymentId <= 0) {
      return bad(res, "ID payment không hợp lệ", 400);
    }

    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        invoice: {
          select: { id: true },
        },
      },
    });

    assertSePayTransferCheckoutEligible(payment);

    const checkout = buildSePayBankTransferCheckout({
      paymentId: payment.id,
      invoiceId: payment.invoice.id,
      amount: Number(payment.amount),
    });

    return success(
      res,
      checkout,
      "Tạo link thanh toán ONLINE thành công",
      200,
    );
  } catch (e) {
    if (e instanceof PaymentInitiationError) {
      return bad(res, e.message, e.status);
    }

    logger.error(
      {
        err: e,
        userId: req.user?.id,
        paymentId: req.params?.id,
      },
      "Create payment checkout link failed",
    );

    return bad(res, "Có lỗi xảy ra", 500);
  }
}
