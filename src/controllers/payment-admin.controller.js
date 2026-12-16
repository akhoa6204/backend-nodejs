import { prisma } from "../config/prisma.js";
import { bad, success } from "../utils/response.js";
import {
  mapPaymentError,
  PAYMENT_DETAIL_SELECT,
  parsePaymentId,
  presentPayment,
} from "../contracts/payment.contract.js";
import { updatePaymentStatus } from "../services/payment/payment.service.js";
import baseLogger from "../utils/logger.js";
import { paymentExpiresAt } from "../services/payment/expiration.service.js";
import {
  completeCashRefund,
  createRefundPayment,
  mapRefundError,
} from "../services/payment/refund.service.js";

const logger = baseLogger.child({
  module: "PaymentController",
});

export async function create(req, res) {
  try {
    const { invoiceId, method, amount, type } = req.body || {};

    if (!invoiceId) {
      return bad(res, "invoiceId là trường bắt buộc", 400);
    }

    if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
      return bad(res, "Số tiền cần thanh toán không hợp lệ", 400);
    }

    if (!["CASH", "TRANSFER"].includes(method)) {
      return bad(
        res,
        "Phương thức thanh toán không hợp lệ (chỉ hỗ trợ CASH hoặc TRANSFER)",
        400,
      );
    }

    if (
      type &&
      !["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT"].includes(type)
    ) {
      return bad(res, "Loại thanh toán không hợp lệ.", 400);
    }

    const invoice = await prisma.invoice.findUnique({
      where: {
        id: Number(invoiceId),
      },
      select: {
        status: true,
      },
    });

    if (!invoice) {
      return bad(res, "Không tồn tại Hóa đơn", 400);
    }

    if (invoice.status === "DONE") {
      return bad(res, "Hóa đơn đã được thanh toán", 400);
    }

    if (invoice.status === "CANCELLED") {
      return bad(res, "Hóa đơn đã được hủy bỏ", 400);
    }

    const existedRoomOrDeposit = await prisma.payment.findFirst({
      where: {
        invoiceId: Number(invoiceId),
        type: {
          in: ["ROOM_PAYMENT", "DEPOSIT"],
        },
      },
      select: {
        id: true,
      },
    });

    let paymentType = type;

    if (!paymentType) {
      paymentType = existedRoomOrDeposit ? "SERVICE_PAYMENT" : "ROOM_PAYMENT";
    }

    if (paymentType === "SERVICE_PAYMENT" && !existedRoomOrDeposit) {
      return bad(
        res,
        "Không thể tạo thanh toán SERVICE khi chưa có ROOM hoặc DEPOSIT",
        400,
      );
    }

    const payment = await prisma.payment.create({
      data: {
        invoiceId: Number(invoiceId),
        amount: Number(amount),
        method,
        type: paymentType,
        expiredAt: paymentExpiresAt({ type: paymentType }),
      },
      select: {
        id: true,
      },
    });

    return success(
      res,
      {
        paymentId: payment.id,
      },
      "Tạo thanh toán thành công",
      201,
    );
  } catch (error) {
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        invoiceId: req.body?.invoiceId,
        paymentType: req.body?.type,
        paymentMethod: req.body?.method,
      },
      "Create payment failed",
    );

    return bad(res, "Có lỗi xảy ra", 500);
  }
}

export async function createRefund(req, res) {
  try {
    const body = req.body || {};
    const allowedFields = new Set(["amount", "method", "reason"]);
    if (Object.keys(body).some((field) => !allowedFields.has(field))) {
      return bad(res, "Refund request contains unsupported fields", 400);
    }

    const payment = await createRefundPayment(prisma, {
      originalPaymentId: req.params.paymentId,
      amount: body.amount,
      method: body.method,
      refundReason: body.reason,
      createdByUserId: req.user?.id,
    });

    logger.info(
      {
        refundPaymentId: payment.id,
        originalPaymentId: payment.originalPaymentId,
        invoiceId: payment.invoiceId,
        creatorUserId: req.user.id,
        method: payment.method,
        status: payment.status,
      },
      "Refund attempt created",
    );
    return success(res, presentPayment(payment), "Tạo yêu cầu hoàn tiền thành công", 201);
  } catch (error) {
    const mapped = mapRefundError(error);
    if (mapped.status === 409) {
      logger.warn(
        {
          originalPaymentId: req.params?.paymentId,
          creatorUserId: req.user?.id,
          outcome: error.code,
        },
        "Refund creation rejected",
      );
    } else if (mapped.status === 500) {
      logger.error(
        {
          err: error,
          originalPaymentId: req.params?.paymentId,
          creatorUserId: req.user?.id,
        },
        "Create refund failed",
      );
    }
    return bad(res, mapped.message, mapped.status);
  }
}

export async function updateRefundStatus(req, res) {
  try {
    const body = req.body || {};
    if (Object.keys(body).length !== 1 || !Object.hasOwn(body, "status")) {
      return bad(res, "Refund status request must contain only status", 400);
    }
    const payment = await completeCashRefund(prisma, {
      refundId: req.params.refundId,
      status: body.status,
    });
    logger.info(
      {
        refundId: payment.id,
        originalPaymentId: payment.originalPaymentId,
        invoiceId: payment.invoiceId,
        resultingStatus: payment.status,
      },
      "Cash refund status updated",
    );
    return success(res, presentPayment(payment), "Cập nhật trạng thái hoàn tiền thành công", 200);
  } catch (error) {
    const mapped = mapRefundError(error);
    if (mapped.status === 500) {
      logger.error(
        { err: error, refundId: req.params?.refundId },
        "Update cash refund status failed",
      );
    }
    return bad(res, mapped.message, mapped.status);
  }
}

export async function getById(req, res) {
  try {
    const paymentId = parsePaymentId(req.params.id);
    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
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
      "Get staff Payment failed",
    );
    return bad(res, "Có lỗi xảy ra", 500);
  }
}

export async function updateStatus(req, res) {
  try {
    const { status } = req.body || {};

    const result = await updatePaymentStatus(prisma, req.params.id, status);

    return success(res, result, "Cập nhật trạng thái payment thành công", 200);
  } catch (error) {
    const mapped = mapPaymentError(error);

    if (mapped.status === 500) {
      logger.error(
        {
          err: error,
          userId: req.user?.id,
          paymentId: req.params?.id,
          status: req.body?.status,
        },
        "Update payment status failed",
      );
    }

    return bad(res, mapped.message, mapped.status);
  }
}
