import test from "node:test";
import assert from "node:assert/strict";
import { fillTemplate, renderGuestTemplateEmail } from "../src/integrations/mail/guest-template-email.js";
import { bookingEmailVariables, findDueBookingIds, hotelDate, previewGuestEmail, sendBookingEmail } from "../src/services/guest-email.service.js";
import { SETTING_DEFAULTS, validateSettingGroup } from "../src/validators/setting.validator.js";

const booking = {
  id: 7, bookingCode: "DS-7", fullName: "Lê <Bình>", email: "guest@example.test",
  checkIn: new Date("2027-01-20T00:00:00Z"), checkOut: new Date("2027-01-22T00:00:00Z"), status: "CONFIRMED",
  room: { name: "301", roomType: { name: "Deluxe" } }, cancelReason: null,
};

function fakeClient({ templates = {}, logs = [] } = {}) {
  const settings = { emailTemplates: { ...SETTING_DEFAULTS.emailTemplates, ...templates } };
  const calls = { findMany: [] };
  return {
    calls, logs,
    setting: { findUnique: async ({ where }) => (settings[where.key] ? { key: where.key, value: settings[where.key] } : null) },
    booking: {
      findUnique: async () => booking,
      findMany: async (args) => { calls.findMany.push(args); return [{ id: 7 }]; },
    },
    guestEmailLog: {
      create: async ({ data }) => {
        if (logs.some((row) => row.bookingId === data.bookingId && row.type === data.type))
          throw Object.assign(new Error("dup"), { code: "P2002" });
        logs.push(data);
        return data;
      },
      deleteMany: async ({ where }) => { logs.splice(0, logs.length, ...logs.filter((row) => !(row.bookingId === where.bookingId && row.type === where.type))); },
    },
  };
}

test("default email templates are valid settings", () => {
  assert.deepEqual(validateSettingGroup("emailTemplates", SETTING_DEFAULTS.emailTemplates), SETTING_DEFAULTS.emailTemplates);
  assert.throws(() => validateSettingGroup("emailTemplates", { ...SETTING_DEFAULTS.emailTemplates, arrivalReminder: { ...SETTING_DEFAULTS.emailTemplates.arrivalReminder, daysBefore: 9 } }));
});

test("placeholders are filled and HTML is escaped", () => {
  assert.equal(fillTemplate("Xin chào {{ guestName }} - {{unknown}}", { guestName: "An" }), "Xin chào An - ");
  const variables = bookingEmailVariables(booking, { hotel: { name: "Diamond Sea", phone: "0236" }, origin: "https://fe.example" });
  assert.equal(variables.checkIn, "20/01/2027");
  assert.equal(variables.bookingLink, "https://fe.example/account/bookings/7");
  const { subject, html } = renderGuestTemplateEmail({ subject: "Mã {{bookingCode}}", body: "Chào {{guestName}}\n\nLink: {{bookingLink}}" }, variables);
  assert.equal(subject, "Mã DS-7");
  assert.match(html, /Lê &lt;Bình&gt;/);
  assert.match(html, /<a href="https:\/\/fe.example\/account\/bookings\/7"/);
});

test("each automatic email is sent once per booking", async () => {
  const client = fakeClient();
  const sent = [];
  const transport = { sendMail: async (mail) => { sent.push(mail); } };
  assert.equal((await sendBookingEmail("CANCELLATION", 7, { client, transport })).outcome, "SENT");
  assert.equal((await sendBookingEmail("CANCELLATION", 7, { client, transport })).outcome, "ALREADY_SENT");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "guest@example.test");
});

test("a failed send removes the log row so it can be retried", async () => {
  const client = fakeClient();
  const transport = { sendMail: async () => { throw new Error("smtp down"); } };
  await assert.rejects(sendBookingEmail("ARRIVAL_REMINDER", 7, { client, transport }), /smtp down/);
  assert.equal(client.logs.length, 0);
});

test("disabled templates are not sent", async () => {
  const client = fakeClient({ templates: { cancellation: { ...SETTING_DEFAULTS.emailTemplates.cancellation, enabled: false } } });
  assert.equal((await sendBookingEmail("CANCELLATION", 7, { client, transport: { sendMail: async () => {} } })).outcome, "DISABLED");
});

test("due bookings: arrival within daysBefore, review invite after checkout without review", async () => {
  const client = fakeClient();
  const now = new Date("2027-01-19T02:00:00Z");
  assert.equal(hotelDate(now), "2027-01-19");
  await findDueBookingIds("ARRIVAL_REMINDER", { client, now });
  const arrival = client.calls.findMany[0].where;
  assert.equal(arrival.status, "CONFIRMED");
  assert.equal(arrival.checkIn.lte.toISOString(), "2027-01-20T00:00:00.000Z");
  await findDueBookingIds("REVIEW_INVITE", { client, now });
  const invite = client.calls.findMany[1].where;
  assert.equal(invite.status, "CHECKED_OUT");
  assert.deepEqual(invite.review, { is: null });
  assert.equal(invite.checkOut.lte.toISOString(), "2027-01-18T00:00:00.000Z");
});

test("preview renders a draft with sample data and rejects unknown types", async () => {
  const client = fakeClient();
  const preview = await previewGuestEmail({ type: "REVIEW_INVITE", subject: "Cảm ơn {{guestName}}" }, { client });
  assert.equal(preview.subject, "Cảm ơn Nguyễn Văn An");
  await assert.rejects(previewGuestEmail({ type: "X" }, { client }), (error) => error.status === 400);
});
