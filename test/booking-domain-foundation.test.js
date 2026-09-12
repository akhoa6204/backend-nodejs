import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  BookingEmailLocale,
  BookingStatus,
  InvoiceItemType,
  InvoiceStatus,
  PaymentStatus,
  PaymentType,
} from "@prisma/client";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schema = await readFile(path.join(root, "prisma/schema.prisma"), "utf8");
const migration = await readFile(
  path.join(root, "prisma/migrations/20260902090000_booking_domain_foundation/migration.sql"),
  "utf8",
);

test("Booking lifecycle and locale enums match the Java domain", () => {
  assert.deepEqual(Object.values(BookingStatus), [
    "PENDING", "CONFIRMED", "CANCELLED", "CHECKED_IN", "CHECKED_OUT", "NO_SHOW", "OVERDUE",
  ]);
  assert.deepEqual(Object.values(BookingEmailLocale), ["VI", "EN"]);
});

test("Invoice and Payment enums are ready for later Booking gates", () => {
  assert.deepEqual(Object.values(InvoiceStatus), ["PENDING", "ACTIVE", "DONE", "CANCELLED"]);
  assert.deepEqual(Object.values(PaymentStatus), ["PENDING", "SUCCESS", "FAILED"]);
  assert.deepEqual(Object.values(PaymentType), [
    "DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT", "REFUND",
  ]);
  assert.deepEqual(Object.values(InvoiceItemType), ["ROOM", "SERVICE", "FEE", "TAX"]);
});

test("Booking and cancellation persistence contains required foundation fields", () => {
  assert.match(schema, /bookingCode\s+String\s+@unique\s+@map\("booking_code"\)/);
  assert.match(schema, /emailLocale\s+BookingEmailLocale\s+@default\(VI\)/);
  assert.match(schema, /refundable\s+Boolean\s+@default\(false\)/);
  assert.match(schema, /@@index\(\[status, createdAt\]\)/);
  assert.match(schema, /staffCancel\s+Boolean\s+@default\(false\)/);
  assert.match(schema, /cancelledBy\s+User\s+@relation\(fields: \[userId\].*onDelete: Restrict\)/);
});

test("InvoicePromotion is a multi-row immutable promotion snapshot", () => {
  assert.match(schema, /model InvoicePromotion \{/);
  assert.match(schema, /invoicePromotions\s+InvoicePromotion\[\]/);
  assert.match(schema, /promotionCode\s+String\?/);
  assert.match(schema, /discountType\s+DiscountType/);
  assert.doesNotMatch(schema, /InvoicePromotion[\s\S]*?promotion\s+Promotion\s+@relation/);
  assert.match(migration, /CREATE TABLE `InvoicePromotion`/);
  assert.match(migration, /ON DELETE CASCADE ON UPDATE CASCADE/);
});

test("migration is limited to Booking foundation tables", () => {
  for (const table of ["Booking", "CancelReason", "Invoice", "InvoiceItem", "Payment", "InvoicePromotion"])
    assert.match(migration, new RegExp(`\\\`${table}\\\``));
  for (const unrelated of ["Room", "RoomType", "Promotion", "HousekeepingTask"])
    assert.doesNotMatch(migration, new RegExp(`ALTER TABLE \\\`${unrelated}\\\``));
});
