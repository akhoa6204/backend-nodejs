import "./config/env.js";
import express from "express";
import morgan from "morgan";
import cors from "cors";
import swaggerUi from "swagger-ui-express";
import { swaggerSpec } from "./docs/swagger.js";
import { getCorsOptions } from "./config/cors.js";
import { apiNotFound, globalErrorHandler } from "./middlewares/error.middleware.js";
import { auditTrail } from "./middlewares/audit.middleware.js";
import {
  registerApiRoutes,
  registerWebhookRoutes,
} from "./routes/index.js";

export const app = express();

app.use(morgan("dev"));
app.use(cors(getCorsOptions()));

// SePay HMAC covers the exact request bytes, so this route must run before the
// application-wide JSON parser. The router applies its own bounded raw parser.
registerWebhookRoutes(app);
app.use(express.json());

app.get("/api-docs.json", (req, res) => res.json(swaggerSpec));
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));

app.use("/uploads", express.static("uploads"));

// Health check
app.get("/health", (req, res) => res.json({ ok: true }));

// Activity log for staff changes; see constants/audit-actions.js.
app.use("/api", auditTrail());
registerApiRoutes(app);

app.use(apiNotFound);
app.use(globalErrorHandler);
