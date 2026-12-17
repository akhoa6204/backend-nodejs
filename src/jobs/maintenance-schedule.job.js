import cron from "node-cron";
import { prisma } from "../config/prisma.js";
import baseLogger from "../utils/logger.js";
import { runDueMaintenanceSchedules } from "../services/maintenance-schedule.service.js";

const logger = baseLogger.child({ module: "MaintenanceScheduleJob" });
export const MAINTENANCE_SCHEDULE_CRON = "0 6 * * *";
let schedulerTask = null;

export function startMaintenanceScheduleScheduler({ client = prisma, cronLibrary = cron, logger: log = logger } = {}) {
  if (schedulerTask) return schedulerTask;
  schedulerTask = cronLibrary.schedule(
    MAINTENANCE_SCHEDULE_CRON,
    () => void runDueMaintenanceSchedules({ client })
      .then((result) => log.info(result, "Maintenance schedules processed"))
      .catch((error) => log.error({ err: error }, "Maintenance schedule run failed")),
    { timezone: "Asia/Ho_Chi_Minh" },
  );
  return schedulerTask;
}
