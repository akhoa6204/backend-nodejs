import dotenv from "dotenv";

// Load .env exactly once. Import this module before anything else in the
// entry points (app.js, server.js) so modules that read process.env at load
// time, such as the logger, see the configured values.
dotenv.config({ quiet: true });

export const env = Object.freeze({
  get nodeEnv() {
    return process.env.NODE_ENV || "development";
  },
  get isProduction() {
    return process.env.NODE_ENV === "production";
  },
  get port() {
    return Number(process.env.PORT) || 3001;
  },
});
