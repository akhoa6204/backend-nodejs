import { prisma } from "../../lib/prisma.js";
import { reconcileSePayPayment } from "../../payment/reconciliation.js";
import { parseSePayWebhook, SePayPayloadError } from "../../integrations/sepay/payload.js";
import baseLogger from "../../utils/logger.js";
import { webhookAck, webhookError } from "../../utils/response.js";

const logger = baseLogger.child({
  module: "SePayWebhookController",
});

export function createReceiveSePayWebhook({
  client = prisma,
  log = logger,
} = {}) {
  return async function handleSePayWebhook(req, res) {
    let event;

    try {
      event = parseSePayWebhook(req.body);
    } catch (error) {
      if (error instanceof SePayPayloadError) {
        log.warn(
          {
            provider: "SEPAY",
            outcome: "IGNORED",
            reason: error.code,
            ...error.safeContext,
          },
          "SePay webhook ignored during payload validation",
        );

        return webhookAck(res);
      }

      log.error(
        {
          err: error,
          provider: "SEPAY",
          outcome: "FAILED",
        },
        "Unexpected SePay payload parsing failure",
      );

      return webhookError(res);
    }

    try {
      const result = await reconcileSePayPayment(client, event);

      const context = {
        provider: "SEPAY",
        outcome: result.outcome,
        reason: result.reason,
        providerTransactionId: result.providerTransactionId,
        paymentId: result.paymentId,
        invoiceId: result.invoiceId,
        bookingId: result.bookingId,
        resultingStatus: result.resultingStatus,
      };

      if (result.outcome === "PROCESSED") {
        log.info(context, "SePay Payment reconciled");
      } else {
        log.warn(context, "SePay webhook safely ignored or deduplicated");
      }

      return webhookAck(res);
    } catch (error) {
      log.error(
        {
          err: error,
          provider: "SEPAY",
          outcome: "FAILED",
          providerTransactionId: event?.providerTransactionId,
          paymentId: event?.paymentId,
        },
        "SePay Payment reconciliation failed",
      );

      return webhookError(res);
    }
  };
}

export const receiveSePayWebhook = createReceiveSePayWebhook();
