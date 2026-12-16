import assert from "node:assert/strict";
import test from "node:test";
import { getDashboardOverview } from "../src/services/dashboard.service.js";

test("Dashboard revenue follows Java DONE Invoice accounting and never queries Payment", async () => {
  let invoiceQuery;
  const client = {
    booking: { count: async () => 0 },
    room: { count: async (args) => args ? 0 : 1 },
    user: { count: async () => 0 },
    invoice: { findMany: async (args) => {
      invoiceQuery = args;
      return [{ subtotal: "125.00", discountAmount: "25.00" }];
    } },
  };
  const result = await getDashboardOverview(client, new Date("2026-09-01T18:30:00Z"));
  assert.equal(result.weekRevenue, 100);
  assert.equal(invoiceQuery.where.status, "DONE");
  assert.equal(client.payment, undefined);
});
