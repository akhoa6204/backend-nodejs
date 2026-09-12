import { app } from "./app.js";
import dotenv from "dotenv";
import { prisma } from "./lib/prisma.js";
import { initSocket } from "./lib/socket.js";
import http from "http";
import { startBookingNoShowScheduler } from "./jobs/bookingNoShow.job.js";
import { startBookingOverdueScheduler } from "./jobs/bookingOverdue.job.js";
import { startPaymentExpirationScheduler } from "./jobs/paymentExpiration.job.js";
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
