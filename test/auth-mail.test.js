import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { mailer } from "../src/integrations/mail/mail.client.js";
import { sendResetPasswordEmail } from "../src/integrations/mail/password-reset-email.js";
import {
  createPasswordResetRequest,
  replacePasswordFromReset,
} from "../src/services/auth.service.js";

test("mail integration retains configured SMTP mechanics without exposing credentials", async () => {
  assert.equal(typeof mailer.sendMail, "function");
  const source = await readFile(new URL("../src/integrations/mail/mail.client.js", import.meta.url), "utf8");
  assert.match(source, /nodemailer\.createTransport/);
  assert.match(source, /secure: false/);
  assert.doesNotMatch(source, /console\.(?:log|warn|error)/);
  assert.doesNotMatch(source, /logger\.(?:warn|info|error|debug)\([^)]*SMTP_PASS/s);
});

test("Auth reset email keeps locale, link, sender, and provider send contract", async () => {
  const messages = [];
  await sendResetPasswordEmail({
    to: "recipient@example.invalid",
    token: "123456",
    fullName: "Guest",
    locale: "EN",
    transport: { sendMail: async (message) => messages.push(message) },
  });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, "recipient@example.invalid");
  assert.match(messages[0].subject, /Reset your/);
  assert.match(messages[0].html, /reset-password\?token=123456/);
  assert.equal(Object.hasOwn(messages[0], "attachments"), false);
});

test("password-reset request stores and emails the same six-digit code", async () => {
  let persisted;
  let sent;
  let deletedForUser;
  const now = Date.parse("2026-09-07T10:00:00.000Z");
  const client = {
    user: { findUnique: async () => ({ id: 7, email: "user@example.invalid" }) },
    passwordResetToken: {
      deleteMany: async ({ where }) => { deletedForUser = where.userId; },
      create: async ({ data }) => { persisted = data; },
    },
  };
  await createPasswordResetRequest(
    { email: "user@example.invalid", locale: "VI" },
    { client, now: () => now, sendEmail: async (message) => { sent = message; } },
  );
  assert.match(persisted.token, /^\d{6}$/);
  assert.equal(persisted.expiresAt.getTime(), now + 15 * 60 * 1000);
  assert.match(sent.token, /^\d{6}$/);
  assert.equal(persisted.token, sent.token);
  assert.equal(sent.to, "user@example.invalid");
  assert.equal(deletedForUser, 7);
});

test("password-reset confirmation updates the BCrypt hash and marks the plaintext token used", async () => {
  let lookup;
  const operations = [];
  const client = {
    passwordResetToken: {
      findUnique: async (args) => {
        lookup = args;
        return ({
        id: 9,
        userId: 7,
        used: false,
        expiresAt: new Date("2026-09-07T10:15:00.000Z"),
        });
      },
    },
    $transaction: async (work) => work({
      passwordResetToken: {
        update: async (args) => { operations.push({ kind: "token", args }); },
      },
      user: {
        update: async (args) => { operations.push({ kind: "user", args }); },
      },
    }),
  };
  await replacePasswordFromReset(
    { token: "123456", password: "replacement-password" },
    { client, now: new Date("2026-09-07T10:00:00.000Z") },
  );
  assert.deepEqual(operations.map((item) => item.kind), ["user", "token"]);
  assert.deepEqual(lookup.where, { token: "123456" });
  assert.notEqual(operations[0].args.data.passwordHash, "replacement-password");
  assert.equal(operations[0].args.data.passwordHash.startsWith("$2"), true);
  assert.deepEqual(operations[1].args, { where: { id: 9 }, data: { used: true } });
});
