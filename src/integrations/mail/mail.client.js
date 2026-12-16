import nodemailer from "nodemailer";
import baseLogger from "../../utils/logger.js";

const logger = baseLogger.child({ module: "MailTransport" });
const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, FE_ORIGIN } = process.env;

export const mailFrontendOrigin = FE_ORIGIN;
export const mailSenderUser = SMTP_USER;

if (!SMTP_HOST || !SMTP_PORT || !SMTP_USER || !SMTP_PASS || !FE_ORIGIN) {
  logger.warn(
    { outcome: "INCOMPLETE_CONFIGURATION" },
    "Missing SMTP/FE_ORIGIN configuration; email sending may not work properly",
  );
}

export const mailer = nodemailer.createTransport({
  host: SMTP_HOST,
  port: Number(SMTP_PORT),
  secure: false,
  auth: {
    user: SMTP_USER,
    pass: SMTP_PASS,
  },
});
