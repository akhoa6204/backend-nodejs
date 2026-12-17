import { escapeHtml } from "./booking-confirmation-email.js";
import { mailer, mailSenderUser } from "./mail.client.js";

const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

/** Replaces {{name}} placeholders; unknown names are left empty. */
export function fillTemplate(template, variables = {}) {
  return String(template ?? "").replace(PLACEHOLDER, (_, key) =>
    variables[key] == null ? "" : String(variables[key]));
}

/** Renders an editable plain-text template into a simple branded HTML email. */
export function renderGuestTemplateEmail(template, variables) {
  const subject = fillTemplate(template.subject, variables).replace(/\s+/g, " ").trim();
  const text = fillTemplate(template.body, variables);
  const paragraphs = text.split(/\n{2,}/).map((block) =>
    `<p style="margin:0 0 14px;line-height:1.6">${escapeHtml(block).replace(/\n/g, "<br>")
      .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#2E90FA">$1</a>')}</p>`).join("");
  const hotel = escapeHtml(variables.hotelName ?? "");
  const html = `<!doctype html><html lang="vi"><body style="margin:0;background:#F7F5F0;font-family:Arial,sans-serif;color:#163B47"><main style="max-width:620px;margin:auto;background:#FFFDFC;padding:28px">
<header style="text-align:center;margin-bottom:20px"><strong style="font-size:22px;color:#2E90FA">${hotel}</strong></header>
${paragraphs}
<footer style="margin-top:24px;color:#66716F;font-size:12px;text-align:center">${hotel}${variables.hotelPhone ? ` · ${escapeHtml(variables.hotelPhone)}` : ""}</footer>
</main></body></html>`;
  return { subject, html, text };
}

export async function sendGuestTemplateEmail({ to, template, variables, transport = mailer }) {
  const { subject, html, text } = renderGuestTemplateEmail(template, variables);
  await transport.sendMail({ from: `"${variables.hotelName}" <${mailSenderUser}>`, to, subject, html, text });
  return { to, subject };
}
