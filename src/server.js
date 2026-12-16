import { app } from "./app.js";
import dotenv from "dotenv";
import { prisma } from "./config/prisma.js";
import { initSocket } from "./integrations/realtime/socket.js";
import http from "http";
import { startBookingNoShowScheduler } from "./jobs/booking-no-show.job.js";
import { startBookingOverdueScheduler } from "./jobs/booking-overdue.job.js";
import { startPaymentExpirationScheduler } from "./jobs/payment-expiration.job.js";
import logger from "./utils/logger.js";

dotenv.config();
const PORT = process.env.PORT || 3001;

async function main() {
  await prisma.$queryRaw`SELECT 1`;
  const server = http.createServer(app);

  initSocket(server);

  server.listen(PORT, () => {
    startBookingNoShowScheduler();
    startBookingOverdueScheduler();
    startPaymentExpirationScheduler();
    logger.info(`Hotel API listening on http://localhost:${PORT}`);
  });
}

main().catch((e) => {
  logger.error({ err: e }, "Failed to start");
  process.exit(1);
});
