import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { reportRouter } from "../src/routes/report.routes.js";
import { aggregateNights, countedDays, exportMonthlyReportXlsx, getMonthlyReport, stayNights } from "../src/services/report.service.js";

const d = (iso) => new Date(`${iso}T00:00:00.000Z`);
const booking = (id, typeId, checkIn, checkOut, roomTotal, extra = {}) => ({
  id, checkIn: d(checkIn), checkOut: d(checkOut), createdAt: d(extra.createdAt ?? "2026-10-01"), customerId: extra.customerId ?? null, status: extra.status ?? "CHECKED_OUT",
  room: { roomTypeId: typeId }, invoice: { items: [{ type: "ROOM", totalPrice: roomTotal }, { type: "SERVICE", totalPrice: 999999 }] },
});

function fakeClient(bookings, created = bookings) {
  return {
    roomType: { findMany: async () => [{ id: 1, name: "Standard", rooms: [{ id: 1 }, { id: 2 }] }, { id: 2, name: "Suite", rooms: [{ id: 3 }] }] },
    booking: {
      findMany: async ({ where }) => (where.status ? bookings.filter((b) => where.status.in.includes(b.status) && b.checkIn < where.checkIn.lt && b.checkOut > where.checkOut.gt) : created.filter((b) => b.checkIn >= where.checkIn.gte && b.checkIn < where.checkIn.lt)),
    },
  };
}

test("stay nights and month days in hotel time", () => {
  assert.deepEqual(stayNights({ checkIn: d("2026-11-29"), checkOut: d("2026-12-02") }), ["2026-11-29", "2026-11-30", "2026-12-01"]);
  assert.equal(countedDays("2026-11", new Date("2026-12-14T03:00:00Z")).length, 30);
  assert.equal(countedDays("2026-12", new Date("2026-12-14T03:00:00Z")).length, 14);
  assert.equal(countedDays("2027-01", new Date("2026-12-14T03:00:00Z")).length, 0);
});

test("revenue is spread over nights and split across months", () => {
  const totals = aggregateNights([booking(1, 1, "2026-11-29", "2026-12-02", 3000000)], countedDays("2026-11", new Date("2026-12-14T03:00:00Z")));
  assert.equal(totals.soldNights, 2);
  assert.equal(totals.revenue, 2000000);
});

test("monthly report KPIs, comparison, room types and sources", async () => {
  const bookings = [
    booking(1, 1, "2026-11-01", "2026-11-11", 10000000, { customerId: 5, createdAt: "2026-10-22" }), // 10 nights × 1.0m
    booking(2, 2, "2026-11-05", "2026-11-08", 9000000, { createdAt: "2026-11-04" }), // 3 nights × 3.0m
    booking(3, 1, "2026-10-10", "2026-10-15", 4000000), // October, 5 nights × 0.8m
    { ...booking(4, 1, "2026-11-20", "2026-11-22", 2000000, { status: "CANCELLED" }) },
  ];
  const report = await getMonthlyReport({ month: "2026-11" }, { client: fakeClient(bookings), now: new Date("2026-12-14T03:00:00Z") });
  assert.equal(report.compare, "2026-10");
  assert.equal(report.rooms, 3);
  assert.equal(report.availableNights, 90);
  assert.equal(report.soldNights, 13);
  assert.equal(report.kpis.occupancy.value, 14.4);
  assert.equal(report.kpis.roomRevenue.value, 19000000);
  assert.equal(report.kpis.adr.value, 1461538);
  assert.equal(report.kpis.revpar.value, 211111);
  assert.equal(report.kpis.occupancy.previous, 5.4);
  assert.equal(report.kpis.occupancy.delta, 9);
  assert.equal(report.kpis.roomRevenue.delta, 375);
  assert.deepEqual(report.byRoomType.map((r) => [r.name, r.soldNights, r.occupancy, r.adr, r.share]), [["Standard", 10, 16.7, 1000000, 52.6], ["Suite", 3, 10, 3000000, 47.4]]);
  assert.deepEqual(report.lowestOccupancy, { id: 2, name: "Suite", occupancy: 10 });
  assert.deepEqual(report.sources.map((s) => [s.key, s.count]), [["WEBSITE", 1], ["FRONT_DESK", 2]]);
  assert.equal(report.cancelRate, 33.3);
  assert.equal(report.averageStay, 6.5);
  assert.equal(report.averageLeadDays, 6);
  assert.equal(report.yearly.length, 12);
  assert.equal(report.yearly[10].revenue, 19000000);
  assert.equal(report.yearly[11].partial, true);
  await assert.rejects(getMonthlyReport({ month: "11/2026" }, { client: fakeClient([]) }), /YYYY-MM/);
});

test("export has three sheets and the mockup file name", async () => {
  const { filename, buffer } = await exportMonthlyReportXlsx({ month: "2026-11" }, { client: fakeClient([booking(1, 1, "2026-11-01", "2026-11-03", 2000000)]), now: new Date("2026-12-14T03:00:00Z") });
  assert.equal(filename, "bao-cao-thang-11-2026.xlsx");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);
  assert.deepEqual(book.worksheets.map((s) => s.name), ["Tổng quan", "Theo loại phòng", "Theo tháng"]);
  assert.equal(book.getWorksheet("Theo tháng").rowCount, 13);
});

test("routes", () => {
  assert.deepEqual(reportRouter.stack.map((l) => l.route.path), ["/", "/export"]);
});
