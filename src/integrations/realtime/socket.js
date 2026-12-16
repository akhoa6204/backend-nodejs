import { Server } from "socket.io";
import { prisma } from "../../config/prisma.js";
import { verifyAccessToken } from "../../services/auth-token.service.js";
import { permissionsForRole } from "../../constants/permissions.js";
import { loadCurrentAuthUser } from "../../services/auth.service.js";
import { canonicalUserRole } from "../../validators/auth.validator.js";
import { getSocketCorsOptions } from "../../config/cors.js";
import baseLogger from "../../utils/logger.js";
import { canSubscribeToBooking } from "./booking.realtime.js";

let io;
const logger = baseLogger.child({ module: "Socket" });

function bearerToken(value) {
  if (typeof value !== "string" || !value.startsWith("Bearer ")) return null;
  return value.slice(7) || null;
}

export function socketToken(handshake = {}) {
  if (typeof handshake.auth?.token === "string" && handshake.auth.token) {
    return handshake.auth.token;
  }
  return bearerToken(handshake.headers?.authorization);
}

export function parseBookingSubscriptionId(value) {
  if (typeof value === "string" && !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function bookingRoom(id) {
  return `booking_${id}`;
}

export function createSocketAuthenticator(db = prisma) {
  return async (socket, next) => {
    try {
      const token = socketToken(socket.handshake);
      if (!token) throw new Error("Missing token");
      const payload = verifyAccessToken(token);
      const numericId = Number(payload.sub);
      if (!Number.isSafeInteger(numericId) || numericId <= 0) {
        throw new Error("Invalid identity");
      }
      const [revoked, currentUser] = await Promise.all([
        db.invalidatedToken.findUnique({
          where: { id: payload.jti },
          select: { id: true },
        }),
        loadCurrentAuthUser(db, numericId),
      ]);
      const roleName = canonicalUserRole(currentUser);
      if (revoked || !currentUser?.isActive || !roleName) {
        throw new Error("Unauthenticated");
      }

      socket.data.user = {
        id: numericId,
        role: roleName,
        permissions: permissionsForRole(roleName),
      };
      return next();
    } catch (error) {
      logger.debug({ err: error, socketId: socket.id }, "Socket authentication rejected");
      return next(new Error("Unauthenticated"));
    }
  };
}

function reply(ack, value) {
  if (typeof ack === "function") ack(value);
}

export function registerSocketHandlers(socket, db = prisma) {
  logger.debug({ socketId: socket.id, userId: socket.data.user.id }, "Socket connected");

  socket.on("join_booking", async (value, ack) => {
    const bookingId = parseBookingSubscriptionId(value);
    if (!bookingId) return reply(ack, { success: false, error: "Invalid booking ID" });
    try {
      const allowed = await canSubscribeToBooking(db, socket.data.user, bookingId);
      if (!allowed) return reply(ack, { success: false, error: "Forbidden" });
      await socket.join(bookingRoom(bookingId));
      return reply(ack, { success: true, bookingId });
    } catch (error) {
      logger.warn({ err: error, socketId: socket.id, userId: socket.data.user.id, bookingId },
        "Booking socket subscription failed");
      return reply(ack, { success: false, error: "Subscription failed" });
    }
  });

  socket.on("leave_booking", async (value, ack) => {
    const bookingId = parseBookingSubscriptionId(value);
    if (!bookingId) return reply(ack, { success: false, error: "Invalid booking ID" });
    await socket.leave(bookingRoom(bookingId));
    return reply(ack, { success: true, bookingId });
  });

  socket.on("disconnect", () => {
    logger.debug({ socketId: socket.id, userId: socket.data.user.id }, "Socket disconnected");
  });
}

export function initSocket(server, { db = prisma, env = process.env } = {}) {
  io = new Server(server, {
    cors: getSocketCorsOptions(env),
  });

  io.use(createSocketAuthenticator(db));

  io.on("connection", (socket) => {
    registerSocketHandlers(socket, db);
  });

  return io;
}

export function getIO() {
  if (!io) throw new Error("Socket chưa khởi tạo");
  return io;
}
