import { prisma } from "../config/prisma.js";
import { presentPayment } from "../presenters/payment.presenter.js";
import { mapPaymentError } from "../validators/payment.validator.js";
import { updatePaymentStatus } from "../services/payment/payment.service.js";
import * as paymentRequests from "../services/payment/payment-request.service.js";
import { completeCashRefund, createRefundPayment, mapRefundError } from "../services/payment/refund.service.js";
import { AppError } from "../utils/app-error.js";
import { asyncHandler } from "../utils/async-handler.js";
import baseLogger from "../utils/logger.js";
import { success } from "../utils/response.js";

const logger = baseLogger.child({ module: "PaymentController" });

export const create = asyncHandler(async function create(req, res) {
  const data = await paymentRequests.createStaffPayment(req.body || {});
  return success(res, data, "Tạo thanh toán thành công", 201);
});

function mapRefundErrorWithAudit(error, req) {
  const mapped = mapRefundError(error);
  if (mapped.status === 409) {
    logger.warn(
      { originalPaymentId: req?.params?.paymentId, creatorUserId: req?.user?.id, outcome: error.code },
      "Refund creation rejected",
    );
  }
  return mapped;
}

export const createRefund = asyncHandler(async function createRefund(req, res) {
  const body = req.body || {};
  const allowedFields = new Set(["amount", "method", "reason"]);
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    throw new AppError("REFUND_FIELDS_UNSUPPORTED", "Refund request contains unsupported fields", 400);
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
}, { mapError: mapRefundErrorWithAudit });

export const updateRefundStatus = asyncHandler(async function updateRefundStatus(req, res) {
  const body = req.body || {};
  if (Object.keys(body).length !== 1 || !Object.hasOwn(body, "status")) {
    throw new AppError("REFUND_STATUS_ONLY", "Refund status request must contain only status", 400);
  }
  const payment = await completeCashRefund(prisma, { refundId: req.params.refundId, status: body.status });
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
}, { mapError: mapRefundError });

export const getById = asyncHandler(async function getById(req, res) {
  return success(res, await paymentRequests.getPayment(req.params.id), "OK", 200);
});

export const updateStatus = asyncHandler(async function updateStatus(req, res) {
  const { status } = req.body || {};
  const result = await updatePaymentStatus(prisma, req.params.id, status);
  return success(res, result, "Cập nhật trạng thái payment thành công", 200);
}, { mapError: mapPaymentError });
