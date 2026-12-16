import cron from "node-cron";
import { prisma } from "../config/prisma.js";
import baseLogger from "../utils/logger.js";
import { BOOKING_EXPIRATION_TIME_ZONE, expirePendingBookings } from "../services/booking/expiration.service.js";

const logger = baseLogger.child({ module: "BookingNoShowJob" });
export const DEFAULT_BOOKING_PAYMENT_GRACE_MINUTES = 15;
export const BOOKING_NO_SHOW_CRON = "* * * * *";
let activeSweep = null;
let schedulerTask = null;

export function getBookingPaymentGraceMinutes(env = process.env) {
  const raw = env.BOOKING_PAYMENT_GRACE_MINUTES;
  if (raw == null || String(raw).trim() === "") return DEFAULT_BOOKING_PAYMENT_GRACE_MINUTES;
  const value = Number(raw);
  return Number.isFinite(value) && Number.isInteger(value) && value > 0
    ? value
    : DEFAULT_BOOKING_PAYMENT_GRACE_MINUTES;
}

export function runBookingNoShowSweep({
  client = prisma,
  now = new Date(),
  graceMinutes = getBookingPaymentGraceMinutes(),
  logger: log = logger,
} = {}) {
  if (activeSweep) return activeSweep;
  activeSweep = expirePendingBookings({ client, now, graceMinutes, log }).finally(() => {
    activeSweep = null;
  });
  return activeSweep;
}

export function startBookingNoShowScheduler({
  client = prisma,
  env = process.env,
  cronLibrary = cron,
  logger: log = logger,
} = {}) {
  if (schedulerTask) return schedulerTask;
  const configured = env.BOOKING_PAYMENT_GRACE_MINUTES;
  const graceMinutes = getBookingPaymentGraceMinutes(env);
  const configuredNumber = Number(configured);
  if (configured != null && String(configured).trim() !== "" && !(
    Number.isFinite(configuredNumber)
    && Number.isInteger(configuredNumber)
    && configuredNumber > 0
  )) {
    log.warn(
      { configuredValue: configured, fallbackMinutes: graceMinutes },
      `Invalid BOOKING_PAYMENT_GRACE_MINUTES; using ${graceMinutes} minutes`,
    );
  }
  schedulerTask = cronLibrary.schedule(
    BOOKING_NO_SHOW_CRON,
    () => void runBookingNoShowSweep({ client, graceMinutes, logger: log })
      .catch((error) => log.error({ err: error }, "Booking no-show sweep failed")),
    { timezone: BOOKING_EXPIRATION_TIME_ZONE },
  );
  return schedulerTask;
}

export function resetBookingNoShowSchedulerForTests() {
  schedulerTask?.stop?.();
  schedulerTask = null;
  activeSweep = null;
}
