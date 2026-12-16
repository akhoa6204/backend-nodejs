import cron from "node-cron";
import { prisma } from "../config/prisma.js";
import baseLogger from "../utils/logger.js";
import {
  getPaymentExpirationMinutes,
  expirePendingPayments,
} from "../services/payment/expiration.service.js";

const logger = baseLogger.child({ module: "PaymentExpirationJob" });

export const PAYMENT_EXPIRATION_CRON = "*/5 * * * *";

let activeSweep = null;
let schedulerTask = null;

export function runPaymentExpirationSweep({
  client = prisma,
  now = new Date(),
  logger: log = logger,
} = {}) {
  if (activeSweep) return activeSweep;
  activeSweep = expirePendingPayments({ client, now, log }).finally(() => {
    activeSweep = null;
  });
  return activeSweep;
}

export function startPaymentExpirationScheduler({
  client = prisma,
  env = process.env,
  cronLibrary = cron,
  logger: log = logger,
} = {}) {
  if (schedulerTask) return schedulerTask;

  const configured = env.PAYMENT_EXPIRATION_MINUTES;
  const expirationMinutes = getPaymentExpirationMinutes(env);
  const configuredNumber = Number(configured);
  if (
    configured != null
    && String(configured).trim() !== ""
    && !(
      Number.isFinite(configuredNumber)
      && Number.isInteger(configuredNumber)
      && configuredNumber > 0
    )
  ) {
    log.warn(
      { fallbackMinutes: expirationMinutes },
      `Invalid PAYMENT_EXPIRATION_MINUTES; using ${expirationMinutes} minutes`,
    );
  }

  schedulerTask = cronLibrary.schedule(
    PAYMENT_EXPIRATION_CRON,
    () => {
      void runPaymentExpirationSweep({ client, logger: log }).catch((error) => {
        log.error({ err: error }, "Payment expiration sweep failed");
      });
    },
    { timezone: "Asia/Ho_Chi_Minh" },
  );
  return schedulerTask;
}

export function resetPaymentExpirationSchedulerForTests() {
  schedulerTask?.stop?.();
  schedulerTask = null;
  activeSweep = null;
}
