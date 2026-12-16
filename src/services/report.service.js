import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import ExcelJS from "exceljs";
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";

dayjs.extend(utc);
dayjs.extend(timezone);

const TZ = "Asia/Ho_Chi_Minh";
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Bookings that sold the room for their nights. */
const SOLD_STATUSES = ["PENDING", "CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "OVERDUE"];

const invalid = (message) => new AppError("INVALID_REPORT_QUERY", message, 400);
const money = (value) => Number(value ?? 0);
const round = (value, digits = 0) => Math.round(value * 10 ** digits) / 10 ** digits;
const dayKey = (value) => dayjs(value).tz(TZ).format("YYYY-MM-DD");

const parseMonth = (value, field, fallback) => {
  if (value === undefined || value === "") return fallback;
  if (typeof value !== "string" || !MONTH.test(value)) throw invalid(`${field} must be YYYY-MM`);
  return value;
};

/** Nights of a stay as date keys: check-in night up to the night before check-out. */
export function stayNights(booking) {
  const nights = [];
  const end = dayKey(booking.checkOut);
  for (let night = dayjs(dayKey(booking.checkIn)); night.format("YYYY-MM-DD") < end; night = night.add(1, "day")) nights.push(night.format("YYYY-MM-DD"));
  return nights;
}

const roomRevenueOf = (booking) => (booking.invoice?.items ?? []).filter((item) => item.type === "ROOM").reduce((sum, item) => sum + money(item.totalPrice), 0);

/**
 * Days of a month that count: the whole month, or up to today for the
 * current month, or none for a future month.
 */
export function countedDays(month, now) {
  const start = dayjs.tz(`${month}-01`, TZ).startOf("day");
  const total = start.daysInMonth();
  const today = dayjs(now).tz(TZ).format("YYYY-MM-DD");
  if (`${month}-01` > today) return [];
  const days = [];
  for (let i = 0; i < total; i += 1) {
    const key = start.add(i, "day").format("YYYY-MM-DD");
    if (key <= today) days.push(key);
  }
  return days;
}

/** Sold nights and room revenue by month and room type from overlapping bookings. */
export function aggregateNights(bookings, days) {
  const daySet = new Set(days);
  const byType = new Map();
  let soldNights = 0;
  let revenue = 0;
  for (const booking of bookings) {
    const nights = stayNights(booking);
    if (!nights.length) continue;
    const perNight = roomRevenueOf(booking) / nights.length;
    const counted = nights.filter((night) => daySet.has(night)).length;
    if (!counted) continue;
    soldNights += counted;
    revenue += perNight * counted;
    const typeId = booking.room?.roomTypeId;
    const current = byType.get(typeId) ?? { soldNights: 0, revenue: 0 };
    current.soldNights += counted;
    current.revenue += perNight * counted;
    byType.set(typeId, current);
  }
  return { soldNights, revenue, byType };
}

const kpisOf = ({ soldNights, revenue }, availableNights) => ({
  occupancy: availableNights ? round((soldNights / availableNights) * 100, 1) : 0,
  adr: soldNights ? Math.round(revenue / soldNights) : 0,
  revpar: availableNights ? Math.round(revenue / availableNights) : 0,
  roomRevenue: Math.round(revenue),
});

const change = (value, previous, points = false) => ({
  value,
  previous,
  delta: points ? round(value - previous, 1) : previous ? round(((value - previous) / previous) * 100, 1) : null,
});

async function loadBookings(client, from, to) {
  return client.booking.findMany({
    where: { status: { in: SOLD_STATUSES }, checkIn: { lt: to }, checkOut: { gt: from } },
    select: { id: true, checkIn: true, checkOut: true, createdAt: true, customerId: true, room: { select: { roomTypeId: true } }, invoice: { select: { items: { select: { type: true, totalPrice: true } } } } },
  });
}

/** Monthly business report: occupancy, ADR, RevPAR, revenue, sources and room types. */
export async function getMonthlyReport(query = {}, { client = prisma, now = new Date() } = {}) {
  const current = dayjs(now).tz(TZ);
  const month = parseMonth(query.month, "month", current.subtract(current.date() === 1 ? 1 : 0, "month").format("YYYY-MM"));
  const compare = parseMonth(query.compare, "compare", dayjs(`${month}-01`).subtract(1, "month").format("YYYY-MM"));
  const year = month.slice(0, 4);
  const yearStart = dayjs.tz(`${year}-01-01`, TZ);
  const compareStart = dayjs.tz(`${compare}-01`, TZ);
  // Load every booking touching the report year or the comparison month.
  const rangeStart = compareStart.isBefore(yearStart) ? compareStart : yearStart;
  const end = compareStart.add(1, "month").isAfter(yearStart.add(1, "year")) ? compareStart.add(1, "month") : yearStart.add(1, "year");

  const [roomTypes, bookings, created] = await Promise.all([
    client.roomType.findMany({ where: { isActive: true }, select: { id: true, name: true, rooms: { where: { isActive: true }, select: { id: true } } }, orderBy: [{ basePrice: "asc" }, { id: "asc" }] }),
    loadBookings(client, rangeStart.toDate(), end.toDate()),
    client.booking.findMany({
      where: { checkIn: { gte: dayjs.tz(`${month}-01`, TZ).toDate(), lt: dayjs.tz(`${month}-01`, TZ).add(1, "month").toDate() } },
      select: { status: true, checkIn: true, checkOut: true, createdAt: true, customerId: true },
    }),
  ]);
  const rooms = roomTypes.reduce((sum, type) => sum + type.rooms.length, 0);

  const monthDays = countedDays(month, now);
  const compareDays = countedDays(compare, now);
  const main = aggregateNights(bookings, monthDays);
  const previous = aggregateNights(bookings, compareDays);
  const available = rooms * monthDays.length;
  const kpi = kpisOf(main, available);
  const prevKpi = kpisOf(previous, rooms * compareDays.length);

  const yearly = Array.from({ length: 12 }, (_, i) => {
    const key = `${year}-${String(i + 1).padStart(2, "0")}`;
    const days = countedDays(key, now);
    if (!days.length) return { month: key, label: `T${i + 1}`, revenue: null, occupancy: null, partial: false };
    const totals = aggregateNights(bookings, days);
    const k = kpisOf(totals, rooms * days.length);
    return { month: key, label: `T${i + 1}`, revenue: k.roomRevenue, occupancy: k.occupancy, partial: days.length < dayjs(`${key}-01`).daysInMonth() };
  });

  const kept = created.filter((b) => b.status !== "CANCELLED");
  const website = created.filter((b) => b.customerId).length;
  const sources = created.length
    ? [{ key: "WEBSITE", count: website, percent: round((website / created.length) * 100) }, { key: "FRONT_DESK", count: created.length - website, percent: round(((created.length - website) / created.length) * 100) }]
    : [];
  const nightsOf = (b) => stayNights(b).length;
  const leadDays = (b) => Math.max(0, dayjs(dayKey(b.checkIn)).diff(dayjs(dayKey(b.createdAt)), "day"));

  const byRoomType = roomTypes.map((type) => {
    const totals = main.byType.get(type.id) ?? { soldNights: 0, revenue: 0 };
    const k = kpisOf(totals, type.rooms.length * monthDays.length);
    return { id: type.id, name: type.name, rooms: type.rooms.length, soldNights: totals.soldNights, occupancy: k.occupancy, adr: k.adr, revenue: k.roomRevenue, share: kpi.roomRevenue ? round((k.roomRevenue / kpi.roomRevenue) * 100, 1) : 0 };
  });
  const lowest = byRoomType.filter((row) => row.rooms > 0).sort((a, b) => a.occupancy - b.occupancy)[0] ?? null;

  return {
    month,
    compare,
    partial: monthDays.length > 0 && monthDays.length < dayjs(`${month}-01`).daysInMonth(),
    countedThrough: monthDays.at(-1) ?? null,
    rooms,
    availableNights: available,
    soldNights: main.soldNights,
    kpis: {
      occupancy: change(kpi.occupancy, prevKpi.occupancy, true),
      adr: change(kpi.adr, prevKpi.adr),
      revpar: change(kpi.revpar, prevKpi.revpar),
      roomRevenue: change(kpi.roomRevenue, prevKpi.roomRevenue),
    },
    yearly,
    sources,
    cancelRate: created.length ? round(((created.length - kept.length) / created.length) * 100, 1) : 0,
    averageStay: kept.length ? round(kept.reduce((sum, b) => sum + nightsOf(b), 0) / kept.length, 1) : 0,
    averageLeadDays: kept.length ? Math.round(kept.reduce((sum, b) => sum + leadDays(b), 0) / kept.length) : 0,
    byRoomType,
    total: { rooms, soldNights: main.soldNights, occupancy: kpi.occupancy, adr: kpi.adr, revenue: kpi.roomRevenue, share: 100 },
    lowestOccupancy: lowest ? { id: lowest.id, name: lowest.name, occupancy: lowest.occupancy } : null,
  };
}

/** The monthly report as an Excel file. */
export async function exportMonthlyReportXlsx(query = {}, options = {}) {
  const report = await getMonthlyReport(query, options);
  const book = new ExcelJS.Workbook();
  const [y, m] = report.month.split("-");

  const overview = book.addWorksheet("Tổng quan");
  overview.columns = [{ header: "Chỉ số", key: "label", width: 34 }, { header: `Tháng ${m}/${y}`, key: "value", width: 18 }, { header: `So sánh ${report.compare.slice(5)}/${report.compare.slice(0, 4)}`, key: "previous", width: 18 }, { header: "Thay đổi", key: "delta", width: 12 }];
  const kpiRows = [
    ["Công suất phòng (%)", report.kpis.occupancy, " điểm"],
    ["Giá phòng bình quân ADR (₫)", report.kpis.adr, "%"],
    ["Doanh thu / phòng sẵn có RevPAR (₫)", report.kpis.revpar, "%"],
    ["Doanh thu tiền phòng (₫)", report.kpis.roomRevenue, "%"],
  ];
  for (const [label, k, unit] of kpiRows) overview.addRow({ label, value: k.value, previous: k.previous, delta: k.delta === null ? "" : `${k.delta > 0 ? "+" : ""}${k.delta}${unit}` });
  overview.addRow({});
  overview.addRow({ label: "Số phòng", value: report.rooms });
  overview.addRow({ label: "Đêm phòng sẵn có", value: report.availableNights });
  overview.addRow({ label: "Đêm đã bán", value: report.soldNights });
  overview.addRow({ label: "Tỉ lệ huỷ (%)", value: report.cancelRate });
  overview.addRow({ label: "Thời gian ở trung bình (đêm)", value: report.averageStay });
  overview.addRow({ label: "Đặt trước trung bình (ngày)", value: report.averageLeadDays });
  for (const source of report.sources) overview.addRow({ label: `Nguồn: ${source.key === "WEBSITE" ? "Website" : "Lễ tân trực tiếp"} (%)`, value: source.percent });

  const types = book.addWorksheet("Theo loại phòng");
  types.columns = [{ header: "Loại phòng", key: "name", width: 26 }, { header: "Số phòng", key: "rooms", width: 10 }, { header: "Đêm đã bán", key: "soldNights", width: 12 }, { header: "Công suất (%)", key: "occupancy", width: 13 }, { header: "ADR (₫)", key: "adr", width: 14 }, { header: "Doanh thu (₫)", key: "revenue", width: 16 }, { header: "Tỉ trọng (%)", key: "share", width: 12 }];
  for (const row of report.byRoomType) types.addRow(row);
  types.addRow({ name: "Tổng", ...report.total });
  types.getRow(types.rowCount).font = { bold: true };

  const months = book.addWorksheet("Theo tháng");
  months.columns = [{ header: "Tháng", key: "label", width: 10 }, { header: "Doanh thu tiền phòng (₫)", key: "revenue", width: 24 }, { header: "Công suất (%)", key: "occupancy", width: 14 }];
  for (const row of report.yearly) months.addRow({ label: `${row.label}/${y}${row.partial ? "*" : ""}`, revenue: row.revenue ?? "", occupancy: row.occupancy ?? "" });

  for (const sheet of [overview, types, months]) sheet.getRow(1).font = { bold: true };
  return { filename: `bao-cao-thang-${m}-${y}.xlsx`, buffer: Buffer.from(await book.xlsx.writeBuffer()) };
}
