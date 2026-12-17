import cron from "node-cron";
import { prisma } from "../config/prisma.js";
import baseLogger from "../utils/logger.js";
import { runGuestEmailSweep } from "../services/guest-email.service.js";

const logger = baseLogger.child({ module: "GuestEmailJob" });
/** Hourly at minute 5, hotel time: arrival reminders and review invites. */
export const GUEST_EMAIL_CRON = "5 * * * *";
let activeSweep = null;
let schedulerTask = null;

export function runGuestEmailJob({ client = prisma, now = new Date(), log = logger } = {}) {
  if (activeSweep) return activeSweep;
  activeSweep = runGuestEmailSweep({ client, now, log })
    .then((summary) => {
      if (summary.ARRIVAL_REMINDER || summary.REVIEW_INVITE || summary.failed) log.info(summary, "Guest email sweep");
      return summary;
    })
    .finally(() => { activeSweep = null; });
  return activeSweep;
}

export function startGuestEmailScheduler({ client = prisma, cronLibrary = cron, logger: log = logger } = {}) {
  if (schedulerTask) return schedulerTask;
  schedulerTask = cronLibrary.schedule(
    GUEST_EMAIL_CRON,
    () => void runGuestEmailJob({ client, log }).catch((error) => log.error({ err: error }, "Guest email sweep failed")),
    { timezone: "Asia/Ho_Chi_Minh" },
  );
  return schedulerTask;
}

export function resetGuestEmailSchedulerForTests() {
  schedulerTask?.stop?.();
  schedulerTask = null;
  activeSweep = null;
}
