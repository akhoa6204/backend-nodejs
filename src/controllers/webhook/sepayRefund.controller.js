import { prisma } from "../../lib/prisma.js";
import { reconcileSePayRefund } from "../../payment/refund.js";
import { parseSePayRefundWebhook, SePayPayloadError } from "../../integrations/sepay/payload.js";
import baseLogger from "../../utils/logger.js";
import { webhookAck, webhookError } from "../../utils/response.js";

const logger = baseLogger.child({ module: "SePayRefundWebhookController" });

export function createReceiveSePayRefundWebhook({ client = prisma, log = logger } = {}) {
  return async function receiveSePayRefundWebhook(req, res) {
    let event;
    try {
      event = parseSePayRefundWebhook(req.body);
    } catch (error) {
      if (error instanceof SePayPayloadError) {
        log.warn({ provider: "SEPAY", outcome: "IGNORED", reason: error.code, ...error.safeContext },
          "SePay refund webhook ignored during payload validation");
        return webhookAck(res);
      }
      log.error({ err: error, provider: "SEPAY", outcome: "FAILED" },
        "Unexpected SePay refund payload parsing failure");
      return webhookError(res);
    }

    try {
      const result = await reconcileSePayRefund(client, event);
      const context = {
        provider: "SEPAY",
        providerTransactionId: result.providerTransactionId,
        refundPaymentId: result.refundPaymentId,
        originalPaymentId: result.originalPaymentId,
        invoiceId: result.invoiceId,
        bookingId: result.bookingId,
        outcome: result.outcome,
        reason: result.reason,
        resultingStatus: result.resultingStatus,
      };
      if (result.outcome === "PROCESSED") log.info(context, "SePay refund reconciled");
      else log.warn(context, "SePay refund webhook safely ignored or deduplicated");
      return webhookAck(res);
    } catch (error) {
      log.error({
        err: error,
        provider: "SEPAY",
        outcome: "FAILED",
        providerTransactionId: event?.providerTransactionId,
        refundPaymentId: event?.paymentId,
      }, "SePay refund reconciliation failed");
      return webhookError(res);
    }
  };
}

export const receiveSePayRefundWebhook = createReceiveSePayRefundWebhook();
