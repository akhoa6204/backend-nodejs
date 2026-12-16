import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { AUDIT_RULES, matchAuditRule } from "../src/constants/audit-actions.js";
import { permissionsForRole } from "../src/constants/permissions.js";
import { auditTrail } from "../src/middlewares/audit.middleware.js";
import { apiRouteMounts } from "../src/routes/index.js";
import { auditRouter } from "../src/routes/audit.routes.js";
import { auditWhere, buildAuditEntry, listAuditLogs, getAuditFilters, recordAudit, sanitizeForAudit } from "../src/services/audit.service.js";
import { parseAuditQuery } from "../src/validators/audit.validator.js";

const manager = { id: 7, roleName: "MANAGER" };

test("every logged change points at a real API route", () => {
  const routes = new Set();
  for (const [base, router] of apiRouteMounts) {
    for (const layer of router.stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods)) routes.add(`${method.toUpperCase()} ${base}${layer.route.path === "/" ? "" : layer.route.path}`);
    }
  }
  const settingSections = ["hotel", "bookingPolicy", "taxFee", "payment"];
  for (const rule of AUDIT_RULES) {
    const paths = rule.path.includes(":section") ? settingSections.map((s) => rule.path.replace(":section", s)) : [rule.path];
    for (const path of paths) assert.ok(routes.has(`${rule.method} ${path}`), `${rule.method} ${path} is not a route`);
  }
});

test("matches the specific booking action before the generic update", () => {
  assert.equal(matchAuditRule("PATCH", "/api/staff/bookings/12/cancel").rule.action, "BOOKING_CANCELLED");
  assert.equal(matchAuditRule("patch", "/api/staff/bookings/12").rule.action, "BOOKING_UPDATED");
  assert.deepEqual(matchAuditRule("PATCH", "/api/staff/bookings/12/cancel").params, { id: "12" });
  assert.equal(matchAuditRule("GET", "/api/staff/bookings/12"), null);
  assert.equal(matchAuditRule("POST", "/api/auth/login"), null);
  assert.equal(matchAuditRule("POST", "/api/staff/shifts/import/preview"), null);
});

test("masks secrets and trims large values", () => {
  const clean = sanitizeForAudit({ password: "x", newPassword: "y", refreshToken: "t", note: "a".repeat(400), list: Array.from({ length: 60 }, (_, i) => i) });
  assert.equal(clean.password, "***");
  assert.equal(clean.newPassword, "***");
  assert.equal(clean.refreshToken, "***");
  assert.equal(clean.note.length, 301);
  assert.equal(clean.list.length, 51);
  assert.equal(clean.list.at(-1), "… +10");
});

test("builds an entry with the record id from the path or the response", () => {
  const cancel = buildAuditEntry({ method: "PATCH", path: "/api/staff/bookings/5/cancel", body: { reason: "Khách đổi lịch" }, result: { id: 5, code: "DS1", status: "CANCELLED" }, user: manager, ip: "::1" });
  assert.equal(cancel.action, "BOOKING_CANCELLED");
  assert.equal(cancel.category, "BOOKING");
  assert.equal(cancel.entityId, "5");
  assert.deepEqual(cancel.details, { request: { reason: "Khách đổi lịch" }, result: { id: 5, code: "DS1", status: "CANCELLED" } });

  const created = buildAuditEntry({ method: "POST", path: "/api/staff/pricing/rules", body: { name: "Tết" }, result: { id: 9, name: "Tết" }, user: manager });
  assert.equal(created.entityId, "9");
  assert.equal(created.entityType, "PRICING_RULE");

  assert.equal(buildAuditEntry({ method: "POST", path: "/api/staff/pricing/rules", body: {}, user: null }), null);
  assert.equal(buildAuditEntry({ method: "POST", path: "/api/nope", body: {}, user: manager }), null);
});

test("recordAudit stores the actor name and never throws", async () => {
  const rows = [];
  const client = { user: { findUnique: async () => ({ fullName: "Nguyễn Văn An" }) }, auditLog: { create: async ({ data }) => { rows.push(data); return data; } } };
  await recordAudit({ actorId: 7, action: "RATES_CHANGED" }, { client });
  assert.equal(rows[0].actorName, "Nguyễn Văn An");
  const broken = { user: { findUnique: async () => { throw new Error("db down"); } }, auditLog: { create: async () => null } };
  assert.equal(await recordAudit({ actorId: 7, action: "X" }, { client: broken }), null);
});

async function run(app, method, path, body) {
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return response.status;
  } finally {
    server.close();
  }
}

test("middleware logs successful changes only", async () => {
  const entries = [];
  const app = express();
  app.use(express.json());
  app.use("/api", auditTrail({ record: async (entry) => entries.push(entry) }));
  const fakeAuth = (req, res, next) => { req.user = manager; next(); };
  app.patch("/api/staff/bookings/:id/cancel", fakeAuth, (req, res) => res.json({ success: true, data: { id: Number(req.params.id), code: "DS9" } }));
  app.post("/api/staff/pricing/rules", fakeAuth, (req, res) => res.status(400).json({ success: false }));
  app.get("/api/staff/bookings/:id", fakeAuth, (req, res) => res.json({ success: true, data: {} }));

  assert.equal(await run(app, "PATCH", "/api/staff/bookings/3/cancel?x=1", { reason: "r", password: "p" }), 200);
  assert.equal(await run(app, "POST", "/api/staff/pricing/rules", { name: "x" }), 400);
  assert.equal(await run(app, "GET", "/api/staff/bookings/3"), 200);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(entries.length, 1);
  assert.equal(entries[0].action, "BOOKING_CANCELLED");
  assert.equal(entries[0].path, "/api/staff/bookings/3/cancel");
  assert.equal(entries[0].details.request.password, "***");
  assert.deepEqual(entries[0].details.result, { id: 3, code: "DS9" });
});

test("query filters: category, dates in hotel time and search", () => {
  const where = auditWhere(parseAuditQuery({ category: "pricing", from: "2026-12-16", to: "2026-12-16", q: "An" }));
  assert.equal(where.category, "PRICING");
  assert.equal(where.createdAt.gte.toISOString(), "2026-12-15T17:00:00.000Z");
  assert.equal(where.createdAt.lt.toISOString(), "2026-12-16T17:00:00.000Z");
  assert.equal(where.OR.length, 3);
  assert.throws(() => parseAuditQuery({ category: "NOPE" }), /category/);
  assert.throws(() => parseAuditQuery({ action: "NOPE" }), /action/);
  assert.throws(() => parseAuditQuery({ from: "2026-12-10", to: "2026-12-01" }), /before/);
});

test("lists newest first and merges actor counts for filters", async () => {
  const row = { id: 1, createdAt: new Date("2026-12-16T03:00:00Z"), actorId: 7, actorName: "An", actorRole: "MANAGER", action: "RATES_CHANGED", category: "PRICING", entityType: "ROOM_RATE", entityId: null, method: "PUT", path: "/api/staff/pricing/rates", details: null, ip: null };
  let args;
  const client = {
    auditLog: {
      findMany: async (a) => { args = a; return [row]; },
      count: async () => 1,
      groupBy: async ({ by }) => (by.includes("actorId") ? [{ actorId: 7, actorName: "An", actorRole: "MANAGER", _count: { _all: 2 } }, { actorId: 7, actorName: "An cũ", actorRole: "MANAGER", _count: { _all: 1 } }] : [{ category: "PRICING", _count: { _all: 3 } }]),
    },
  };
  const { items, pagination } = await listAuditLogs({ limit: "10" }, { client });
  assert.deepEqual(args.orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
  assert.equal(args.take, 10);
  assert.equal(items[0].actor.fullName, "An");
  assert.equal(pagination.total, 1);
  const filters = await getAuditFilters({ client });
  assert.deepEqual(filters.actors, [{ id: 7, fullName: "An", roleName: "MANAGER", count: 3 }]);
  assert.deepEqual(filters.categories, { PRICING: 3 });
});

test("only managers and admins can read the log", () => {
  assert.ok(permissionsForRole("ADMIN").includes("AUDIT_LOG_READ"));
  assert.ok(permissionsForRole("MANAGER").includes("AUDIT_LOG_READ"));
  assert.ok(!permissionsForRole("RECEPTIONIST").includes("AUDIT_LOG_READ"));
  assert.ok(!permissionsForRole("HOUSEKEEPING").includes("AUDIT_LOG_READ"));
  assert.deepEqual(auditRouter.stack.map((layer) => layer.route.path), ["/", "/filters"]);
});
