import { buildAuditEntry, recordAudit } from "../services/audit.service.js";
import { matchAuditRule } from "../constants/audit-actions.js";

/**
 * Writes an activity log row after each successful change listed in
 * constants/audit-actions.js. Runs before the routers: req.user is set by
 * the route's auth middleware and is read once the response has been sent.
 */
export function auditTrail({ record = recordAudit } = {}) {
  return (req, res, next) => {
    const path = (req.originalUrl || req.url || "").split("?")[0];
    if (req.method === "GET" || !matchAuditRule(req.method, path)) return next();
    const json = res.json.bind(res);
    res.json = (body) => {
      res.locals.auditResult = body?.data;
      return json(body);
    };
    res.on("finish", () => {
      if (res.statusCode >= 400) return;
      const entry = buildAuditEntry({ method: req.method, path, body: req.body, result: res.locals.auditResult, user: req.user, ip: req.ip });
      if (entry) void record(entry);
    });
    return next();
  };
}
