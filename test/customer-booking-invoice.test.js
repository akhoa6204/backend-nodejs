import assert from "node:assert/strict";
import test from "node:test";
import { getCustomerBookingInvoicePrint } from "../src/services/invoice-print.service.js";

test("customer invoice lookup is scoped to the owner's booking and hides the cashier", async () => {
  let where;
  const client = { invoice: { findFirst: async (args) => { where = args.where; return null; } } };
  await assert.rejects(getCustomerBookingInvoicePrint(7, 12, { client }), (error) => error.status === 404);
  assert.deepEqual(where, { bookingId: 12, booking: { status: { not: "NO_SHOW" }, customer: { is: { userId: 7 } } } });
  await assert.rejects(getCustomerBookingInvoicePrint(7, "x", { client }), (error) => error.status === 400);
});
