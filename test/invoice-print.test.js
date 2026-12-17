import assert from "node:assert/strict";
import test from "node:test";
import { getInvoicePrint } from "../src/services/invoice-print.service.js";
import { staffInvoiceRoutes } from "../src/routes/invoice.routes.js";

const d = (iso) => new Date(`${iso}T00:00:00.000Z`);

function fakeClient(invoice) {
  return {
    invoice: { findUnique: async ({ where }) => (where.id === invoice.id ? invoice : null) },
    setting: { findMany: async () => [{ key: "hotel", value: { name: "Diamond Sea Hotel", address: "128 Võ Nguyên Giáp", phone: "0236 3 888 999", email: "booking@diamondsea.vn", taxCode: "0402118765" } }] },
    user: { findUnique: async () => ({ fullName: "Trần Thị Mai" }) },
  };
}

const invoice = {
  id: 912, invoiceCode: "HĐ0912", status: "DONE", issuedAt: d("2026-12-14"), paidAt: d("2026-12-14"), discountAmount: 0, tax: 0,
  items: [
    { id: 1, type: "ROOM", description: null, quantity: 2, unitPrice: 1420000, service: null },
    { id: 2, type: "SERVICE", description: null, quantity: 4, unitPrice: 180000, service: { name: "Bữa sáng" } },
    { id: 3, type: "FEE", description: "Đền bù khăn tắm ố", quantity: 1, unitPrice: 150000, service: null },
  ],
  payments: [
    { type: "DEPOSIT", status: "SUCCESS", amount: 1000000 },
    { type: "ROOM_PAYMENT", status: "SUCCESS", amount: 2710000 },
    { type: "ROOM_PAYMENT", status: "FAILED", amount: 99 },
  ],
  eInvoice: null,
  booking: { id: 95, bookingCode: "DS2612095", fullName: "Lê Văn Hùng", phone: "0905123456", email: "hung@example.com", checkIn: d("2026-12-12"), checkOut: d("2026-12-14"), room: { name: "102", roomType: { name: "Standard" } } },
};

test("builds the printed invoice with labels and money", async () => {
  const doc = await getInvoicePrint(912, { client: fakeClient(invoice), cashierId: 3 });
  assert.equal(doc.hotel.name, "Diamond Sea Hotel");
  assert.equal(doc.invoice.code, "HĐ0912");
  assert.deepEqual(doc.booking, { id: 95, code: "DS2612095", room: "102", roomType: "Standard", checkIn: "2026-12-12", checkOut: "2026-12-14", nights: 2 });
  assert.deepEqual(doc.lines.map((l) => [l.label, l.quantity, l.unit, l.total]), [["Tiền phòng Standard", 2, "NIGHT", 2840000], ["Bữa sáng", 4, "ITEM", 720000], ["Đền bù khăn tắm ố", 1, "ITEM", 150000]]);
  assert.deepEqual(doc.money, { subtotal: 3710000, discount: 0, serviceCharge: 0, serviceChargePercent: 0, tax: 0, vatPercent: 0, total: 3710000, deposit: 1000000, paid: 3710000, refunded: 0, remaining: 0 });
  assert.equal(doc.cashier, "Trần Thị Mai");
});

test("rejects bad and unknown ids", async () => {
  await assert.rejects(getInvoicePrint("abc", { client: fakeClient(invoice) }), /positive integer/);
  await assert.rejects(getInvoicePrint(1, { client: fakeClient(invoice) }), /not found/);
});

test("route is registered", () => {
  assert.ok(staffInvoiceRoutes.stack.some((l) => l.route?.path === "/:invoiceId/print" && l.route.methods.get));
});
