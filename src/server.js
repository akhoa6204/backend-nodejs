import { env } from "./config/env.js";
import { app } from "./app.js";
import { prisma } from "./config/prisma.js";
import { initSocket } from "./integrations/realtime/socket.js";
import http from "http";
import { startBookingNoShowScheduler } from "./jobs/booking-no-show.job.js";
import { startBookingOverdueScheduler } from "./jobs/booking-overdue.job.js";
import { startMaintenanceScheduleScheduler } from "./jobs/maintenance-schedule.job.js";
import { startPaymentExpirationScheduler } from "./jobs/payment-expiration.job.js";
import { startGuestEmailScheduler } from "./jobs/guest-email.job.js";
import logger from "./utils/logger.js";

const PORT = env.port;

async function main() {
  await prisma.$queryRaw`SELECT 1`;
  const server = http.createServer(app);

  initSocket(server);

  server.listen(PORT, () => {
    startBookingNoShowScheduler();
    startBookingOverdueScheduler();
    startMaintenanceScheduleScheduler();
    startPaymentExpirationScheduler();
    startGuestEmailScheduler();
    logger.info(`Hotel API listening on http://localhost:${PORT}`);
  });
}

main().catch((e) => {
  logger.error({ err: e }, "Failed to start");
  process.exit(1);
});
