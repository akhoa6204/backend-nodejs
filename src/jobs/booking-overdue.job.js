import cron from "node-cron";
import { prisma } from "../config/prisma.js";
import baseLogger from "../utils/logger.js";
import { BOOKING_EXPIRATION_TIME_ZONE, markPaidBookingsOverdue } from "../services/booking/expiration.service.js";

const logger = baseLogger.child({ module: "BookingOverdueJob" });
// Every 5 minutes, so the no-show time from the booking policy is honoured.
export const BOOKING_OVERDUE_CRON = "*/5 * * * *";
export const BOOKING_OVERDUE_TIME_ZONE = BOOKING_EXPIRATION_TIME_ZONE;
let activeSweep = null;
let schedulerTask = null;

export function runBookingOverdueSweep({
  client = prisma,
  now = new Date(),
  logger: log = logger,
} = {}) {
  if (activeSweep) return activeSweep;
  activeSweep = markPaidBookingsOverdue({ client, now, log }).finally(() => {
    activeSweep = null;
  });
  return activeSweep;
}

export function startBookingOverdueScheduler({
  client = prisma,
  cronLibrary = cron,
  logger: log = logger,
} = {}) {
  if (schedulerTask) return schedulerTask;
  schedulerTask = cronLibrary.schedule(
    BOOKING_OVERDUE_CRON,
    () => void runBookingOverdueSweep({ client, logger: log })
      .catch((error) => log.error({ err: error }, "Booking overdue sweep failed")),
    { timezone: BOOKING_OVERDUE_TIME_ZONE },
  );
  return schedulerTask;
}

export function resetBookingOverdueSchedulerForTests() {
  schedulerTask?.stop?.();
  schedulerTask = null;
  activeSweep = null;
}
