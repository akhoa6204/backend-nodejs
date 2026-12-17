import { escapeHtml } from "./booking-confirmation-email.js";
import { mailer, mailSenderUser } from "./mail.client.js";

const vnd = (value) => `${new Intl.NumberFormat("vi").format(Math.round(Number(value) || 0))} đ`;
const dmy = (value) => {
  const [y, m, d] = String(value).slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
};

/** Invoice email built from the print-ready invoice (`getInvoicePrint`). */
export function renderInvoiceEmail(doc) {
  const { hotel, invoice, guest, booking, lines, money } = doc;
  const cell = "padding:8px;border-bottom:1px solid #E7E7E2";
  const lineRows = lines.map((line) => `<tr><td style="${cell}">${escapeHtml(line.label)}</td><td style="${cell};text-align:center">${line.quantity}</td><td style="${cell};text-align:right">${vnd(line.unitPrice)}</td><td style="${cell};text-align:right">${vnd(line.total)}</td></tr>`).join("");
  const summary = [
    ["Cộng tiền hàng", vnd(money.subtotal)],
    ...(money.discount ? [["Giảm giá", `− ${vnd(money.discount)}`]] : []),
    ...(money.serviceCharge ? [[`Phí phục vụ (${money.serviceChargePercent}%)`, vnd(money.serviceCharge)]] : []),
    ...(money.tax ? [[`Thuế VAT (${money.vatPercent}%)`, vnd(money.tax)]] : []),
    ["Tổng cộng", vnd(money.total)],
    ["Khách đã trả", vnd(money.paid)],
    ...(money.refunded ? [["Đã hoàn", vnd(money.refunded)]] : []),
    ["Còn phải thu", vnd(money.remaining)],
  ].map(([label, value], index, rows) => {
    const strong = label === "Tổng cộng" || index === rows.length - 1;
    return `<tr><td style="padding:6px;color:#66716F">${escapeHtml(label)}</td><td style="padding:6px;text-align:right;${strong ? "font-weight:700" : ""}">${escapeHtml(value)}</td></tr>`;
  }).join("");
  const stay = `${escapeHtml(booking.roomType ?? "")}${booking.room ? ` · Phòng ${escapeHtml(booking.room)}` : ""} · ${dmy(booking.checkIn)} – ${dmy(booking.checkOut)} (${booking.nights} đêm)`;

  const html = `<!doctype html><html lang="vi"><body style="margin:0;background:#F7F5F0;font-family:Arial,sans-serif;color:#163B47"><main style="max-width:680px;margin:auto;background:#FFFDFC;padding:28px">
<header style="text-align:center"><strong style="font-size:24px;color:#2E90FA">${escapeHtml(hotel.name)}</strong><div style="color:#66716F;font-size:13px">${escapeHtml(hotel.address ?? "")}${hotel.phone ? ` · ${escapeHtml(hotel.phone)}` : ""}</div>
<h1 style="font-size:22px;margin:20px 0 4px">HOÁ ĐƠN THANH TOÁN</h1><div>Số ${escapeHtml(invoice.code)} · Mã đặt phòng ${escapeHtml(booking.code)}</div></header>
<p>Kính gửi ${escapeHtml(guest.name)},</p><p>Diamond Sea gửi Quý khách hoá đơn cho kỳ lưu trú: ${stay}.</p>
<table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px"><thead><tr style="background:#F0F4F5"><th style="padding:8px;text-align:left">Khoản</th><th style="padding:8px">SL</th><th style="padding:8px;text-align:right">Đơn giá</th><th style="padding:8px;text-align:right">Thành tiền</th></tr></thead><tbody>${lineRows}</tbody></table>
<table role="presentation" style="width:60%;margin:16px 0 0 auto;font-size:14px">${summary}</table>
<p style="color:#66716F;font-size:13px;margin-top:24px">Cảm ơn Quý khách đã lưu trú tại ${escapeHtml(hotel.name)}. Mọi thắc mắc về hoá đơn xin liên hệ ${escapeHtml(hotel.email ?? hotel.phone ?? "lễ tân")}.</p>
</main></body></html>`;

  return { subject: `Hoá đơn ${invoice.code} • ${hotel.name}`, html };
}

export async function sendInvoiceEmail({ to, doc, transport = mailer }) {
  const { subject, html } = renderInvoiceEmail(doc);
  await transport.sendMail({ from: `"${doc.hotel.name}" <${mailSenderUser}>`, to, subject, html });
  return { to, subject };
}
