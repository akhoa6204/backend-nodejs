import pino from "pino";

const isDevelopment = process.env.NODE_ENV !== "production";

const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.x-sepay-signature",
      "req.headers.cookie",
      "request.headers.authorization",
      "request.headers.x-sepay-signature",
      "request.headers.cookie",
      "authorization",
      "signature",
      "apiKey",
      "secret",
      "secretKey",
      "token",
      "accessToken",
      "refreshToken",
      "password",
      "body.password",
      "body.newPassword",
    ],
    censor: "[REDACTED]",
  },
  transport: isDevelopment
    ? {
        target: "pino-pretty",
        options: {
          colorize: true,
          translateTime: "SYS:yyyy-mm-dd HH:MM:ss",
          ignore: "pid,hostname",
        },
      }
    : undefined,
});

export default logger;
