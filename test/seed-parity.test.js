import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  JAVA_SEED_ACCOUNTS,
  JAVA_SEED_AMENITIES,
  JAVA_SEED_ROOM_TYPES,
  JAVA_SEED_SERVICES,
  JAVA_SEED_SHIFTS,
  hotelDate,
} from "../prisma/seed.js";

test("Java development seed inventory is represented exactly", () => {
  assert.equal(JAVA_SEED_ACCOUNTS.length, 12);
  assert.deepEqual(
    JAVA_SEED_ACCOUNTS.reduce((counts, account) => {
      counts[account.role] = (counts[account.role] || 0) + 1;
      return counts;
    }, {}),
    { ADMIN: 1, MANAGER: 2, HOUSEKEEPING: 3, RECEPTIONIST: 3, USER: 3 },
  );
  assert.equal(JAVA_SEED_AMENITIES.length, 20);
  assert.equal(JAVA_SEED_ROOM_TYPES.length, 6);
  assert.equal(JAVA_SEED_ROOM_TYPES.flatMap((item) => item.rooms).length, 18);
  assert.equal(JAVA_SEED_SERVICES.length, 24);
  assert.deepEqual(
    JAVA_SEED_SERVICES.reduce((counts, service) => {
      counts[service.type] = (counts[service.type] || 0) + 1;
      return counts;
    }, {}),
    { SERVICE: 10, EXTRA_FEE: 6, MINIBAR: 4, COMPENSATION: 4 },
  );
  assert.equal(JAVA_SEED_SHIFTS.length, 4);
});

test("canonical accounts use Java emails/password meanings and Node role mappings", () => {
  assert.deepEqual(
    JAVA_SEED_ACCOUNTS.filter((account) => account.role === "USER").map((account) => account.email),
    ["user@diamondsea.hotel.com", "user2@diamondsea.hotel.com", "user3@diamondsea.hotel.com"],
  );
  assert.equal(JAVA_SEED_ACCOUNTS.find((account) => account.role === "ADMIN").password, "admin");
  assert.ok(JAVA_SEED_ACCOUNTS.filter((account) => account.role !== "ADMIN").every((account) => account.password === "123456"));
  assert.ok(JAVA_SEED_ACCOUNTS.filter((account) => account.role === "RECEPTIONIST").every((account) => account.position === "RECEPTION"));
});

test("RoomTypes, Rooms, amenities, and money values match Java fixtures", () => {
  assert.deepEqual(JAVA_SEED_ROOM_TYPES.map((item) => item.name), [
    "STANDARD", "SUPERIOR", "DELUXE", "PREMIUM", "EXECUTIVE", "PRESIDENTIAL",
  ]);
  assert.deepEqual(JAVA_SEED_ROOM_TYPES.map((item) => item.basePrice), [
    "300000.00", "450000.00", "750000.00", "1000000.00", "1250000.00", "1500000.00",
  ]);
  assert.deepEqual(JAVA_SEED_ROOM_TYPES.at(-1).rooms, ["F601", "F602", "F603"]);
  assert.equal(new Set(JAVA_SEED_AMENITIES.map((item) => item.code)).size, 20);
});

test("seed is deterministic, idempotent in structure, and does not fabricate runtime history", async () => {
  const source = await readFile(new URL("../prisma/seed.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /Math\.random/);
  assert.match(source, /\.upsert\(/);
  assert.match(source, /reconcileByName/);
  assert.doesNotMatch(source, /booking\.create|invoice\.create|payment\.create|housekeepingTask\.create|review\.create/);
  assert.doesNotMatch(source, /roomTypeImage\.create|cloudinary/i);
  assert.doesNotMatch(source, /eligibleFor|PromoType|scope:\s*"(?:GLOBAL|ROOM_TYPE|MIN_TOTAL)"/);
});

test("hotel-relative seed dates are calendar-safe and reproducible", () => {
  const now = new Date("2026-09-02T20:00:00.000Z");
  assert.equal(hotelDate(0, now).toISOString(), "2026-09-03T00:00:00.000Z");
  assert.equal(hotelDate(1, now).toISOString(), "2026-09-04T00:00:00.000Z");
});
