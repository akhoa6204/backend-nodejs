import { PaymentInitiationError } from "../services/payment/initiation.service.js";
import * as paymentRequests from "../services/payment/payment-request.service.js";
import { asyncHandler } from "../utils/async-handler.js";
import { success } from "../utils/response.js";

const mapInitiationError = (error) =>
  error instanceof PaymentInitiationError ? { status: error.status, message: error.message } : null;

export const create = asyncHandler(async function create(req, res) {
  const data = await paymentRequests.createCustomerDeposit(req.body || {});
  return success(res, data, "Payment created successfully", 201);
});

export const getById = asyncHandler(async function getById(req, res) {
  const payment = await paymentRequests.getCustomerPayment(req.user.id, req.params.id);
  return success(res, payment, "OK", 200);
});

export const createCheckoutLink = asyncHandler(async function createCheckoutLink(req, res) {
  const checkout = await paymentRequests.createSePayCheckoutLink(req.params.id);
  return success(res, checkout, "Tạo link thanh toán ONLINE thành công", 200);
}, { mapError: mapInitiationError });
