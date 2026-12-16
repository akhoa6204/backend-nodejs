import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import jwt from "jsonwebtoken";
import {
  bookingRoom,
  createSocketAuthenticator,
  parseBookingSubscriptionId,
  registerSocketHandlers,
  socketToken,
} from "../src/integrations/realtime/socket.js";
import { canSubscribeToBooking } from "../src/integrations/realtime/booking.realtime.js";
import { publishRoomInspected } from "../src/integrations/realtime/room-inspection.realtime.js";
import { getCorsOptions } from "../src/config/cors.js";

const jwtEnv = {
  JWT_SECRET: "socket-test-secret-that-is-not-a-runtime-secret",
  JWT_ISSUER: "socket-tests",
  JWT_VALID_DURATION: "300",
  JWT_REFRESHABLE_DURATION: "600",
};

function token(overrides = {}, options = {}) {
  return jwt.sign({ role: "CUSTOMER", roleName: "USER", scope: "ROLE_USER", ...overrides }, jwtEnv.JWT_SECRET, {
    algorithm: "HS256", issuer: jwtEnv.JWT_ISSUER, subject: "11", jwtid: "socket-jti", expiresIn: 300, ...options,
  });
}

async function authenticate(handshake, { revoked = false, currentUser } = {}) {
  const previous = { ...process.env };
  Object.assign(process.env, jwtEnv);
  const socket = { id: "socket-test", handshake, data: {} };
  const db = {
    invalidatedToken: { findUnique: async () => revoked ? { id: "socket-jti" } : null },
    user: { findUnique: async () => currentUser === undefined ? ({
      id: 11, email: "socket@example.invalid", isActive: true,
      type: "CUSTOMER", staff: null,
    }) : currentUser },
  };
  let result;
  await createSocketAuthenticator(db)(socket, (error) => { result = error || null; });
  process.env = previous;
  return { socket, error: result };
}

test("socket token extraction accepts auth token and Bearer header only", () => {
  assert.equal(socketToken({ auth: { token: "a" }, headers: { authorization: "Bearer b" } }), "a");
  assert.equal(socketToken({ headers: { authorization: "Bearer b" } }), "b");
  assert.equal(socketToken({ query: { token: "q" }, headers: {} }), null);
  assert.equal(socketToken({ headers: { authorization: "Basic x" } }), null);
});

test("socket handshake accepts valid JWT without retaining token", async () => {
  const result = await authenticate({ auth: { token: token() }, headers: {} });
  assert.equal(result.error, null);
  assert.deepEqual(Object.keys(result.socket.data.user).sort(), ["id", "permissions", "role"]);
  assert.equal(result.socket.data.user.id, 11);
  assert.equal(result.socket.data.user.role, "USER");
});

test("socket handshake rejects missing, invalid, expired and revoked JWT", async () => {
  assert.equal((await authenticate({ auth: {}, headers: {} })).error.message, "Unauthenticated");
  assert.equal((await authenticate({ auth: { token: "invalid" }, headers: {} })).error.message, "Unauthenticated");
  assert.equal((await authenticate({ auth: { token: token({}, { expiresIn: -1 }) }, headers: {} })).error.message, "Unauthenticated");
  assert.equal((await authenticate({ auth: { token: token() }, headers: {} }, { revoked: true })).error.message, "Unauthenticated");
});

test("socket handshake rejects inactive users and refreshes current role", async () => {
  const inactive = { id: 11, email: "x@example.invalid", isActive: false, type: "CUSTOMER", staff: null };
  assert.equal((await authenticate({ auth: { token: token() }, headers: {} }, { currentUser: inactive })).error.message, "Unauthenticated");

  const currentUser = { id: 11, email: "x@example.invalid", isActive: true, type: "STAFF",
    staff: { position: "HOUSEKEEPING", isAdmin: false } };
  const result = await authenticate({ auth: { token: token({ role: "MANAGER", roleName: "MANAGER" }) }, headers: {} }, { currentUser });
  assert.equal(result.error, null);
  assert.equal(result.socket.data.user.role, "HOUSEKEEPING");
  assert.equal(result.socket.data.user.permissions.includes("USER_UPDATE"), false);
});

test("socket handshake rejects missing or unrepresentable current Staff state", async () => {
  assert.equal((await authenticate({ auth: { token: token() }, headers: {} }, { currentUser: null })).error.message, "Unauthenticated");
  const malformed = { id: 11, email: "x@example.invalid", isActive: true,
    type: "STAFF", staff: { position: "UNKNOWN", isAdmin: false } };
  assert.equal((await authenticate({ auth: { token: token() }, headers: {} }, { currentUser: malformed })).error.message, "Unauthenticated");
});

test("subscription IDs and server room names are constrained", () => {
  assert.equal(parseBookingSubscriptionId(7), 7);
  assert.equal(parseBookingSubscriptionId("7"), 7);
  for (const value of [0, -1, "1x", "booking_7", "", null, 1.2]) assert.equal(parseBookingSubscriptionId(value), null);
  assert.equal(bookingRoom(7), "booking_7");
});

test("customer booking subscription requires Booking to Customer to User ownership", async () => {
  const owned = { booking: { findUnique: async () => ({ customer: { userId: 11 } }) } };
  const foreign = { booking: { findUnique: async () => ({ customer: { userId: 12 } }) } };
  const missing = { booking: { findUnique: async () => null } };
  const user = { id: 11, role: "USER", permissions: ["BOOKING_READ"] };
  assert.equal(await canSubscribeToBooking(owned, user, 7), true);
  assert.equal(await canSubscribeToBooking(foreign, user, 7), false);
  assert.equal(await canSubscribeToBooking(missing, user, 7), false);
});

test("non-customer subscription is permission-based", async () => {
  const db = { booking: { findUnique: async () => { throw new Error("must not query ownership"); } } };
  assert.equal(await canSubscribeToBooking(db, { role: "RECEPTIONIST", permissions: ["BOOKING_READ"] }, 7), true);
  assert.equal(await canSubscribeToBooking(db, { role: "HOUSEKEEPING", permissions: ["HOUSEKEEPING_TASK_READ"] }, 7), false);
});

function fakeSocket(user) {
  const handlers = new Map();
  const joined = [];
  const left = [];
  return {
    id: "fake", data: { user }, handlers, joined, left,
    on(name, handler) { handlers.set(name, handler); },
    async join(room) { joined.push(room); },
    async leave(room) { left.push(room); },
  };
}

test("join is independently authorized and leave affects only the caller socket", async () => {
  let owner = true;
  const db = { booking: { findUnique: async () => owner ? { customer: { userId: 11 } } : { customer: { userId: 12 } } } };
  const socket = fakeSocket({ id: 11, role: "USER", permissions: ["BOOKING_READ"] });
  registerSocketHandlers(socket, db);
  let response;
  await socket.handlers.get("join_booking")(7, (value) => { response = value; });
  assert.deepEqual(response, { success: true, bookingId: 7 });
  assert.deepEqual(socket.joined, ["booking_7"]);
  owner = false;
  await socket.handlers.get("join_booking")(8, (value) => { response = value; });
  assert.deepEqual(response, { success: false, error: "Forbidden" });
  assert.deepEqual(socket.joined, ["booking_7"]);
  await socket.handlers.get("leave_booking")(7, (value) => { response = value; });
  assert.deepEqual(response, { success: true, bookingId: 7 });
  assert.deepEqual(socket.left, ["booking_7"]);
});

test("invalid join and leave inputs never reach room operations", async () => {
  const socket = fakeSocket({ id: 11, role: "USER", permissions: [] });
  registerSocketHandlers(socket, { booking: { findUnique: async () => { throw new Error("unexpected"); } } });
  let joinResponse;
  let leaveResponse;
  await socket.handlers.get("join_booking")("booking_1", (value) => { joinResponse = value; });
  await socket.handlers.get("leave_booking")(-1, (value) => { leaveResponse = value; });
  assert.equal(joinResponse.success, false);
  assert.equal(leaveResponse.success, false);
  assert.equal(socket.joined.length + socket.left.length, 0);
});

test("HTTP and Socket CORS allow configured origins, reject wildcard/unlisted, and permit no-origin clients", async () => {
  const options = getCorsOptions({ CORS_ORIGIN: "https://one.example, https://two.example" });
  const decide = (origin) => new Promise((resolve) => options.origin(origin, (error, allowed) => resolve({ error, allowed })));
  assert.equal((await decide("https://one.example")).allowed, true);
  assert.equal((await decide(undefined)).allowed, true);
  assert.equal((await decide("https://evil.example")).allowed, false);
  assert.equal((await decide("*")).allowed, false);
  const empty = getCorsOptions({ CORS_ORIGIN: "" });
  assert.equal(await new Promise((resolve) => empty.origin("https://one.example", (_error, allowed) => resolve(allowed))), false);
});

test("room inspection publisher owns the exact room, event and minimal payload", () => {
  const emitted = [];
  const socketServer = {
    to(room) {
      return { emit: (event, payload) => emitted.push({ room, event, payload }) };
    },
  };
  publishRoomInspected({ bookingId: 9, inspectionTaskId: 17 }, socketServer);
  assert.deepEqual(emitted, [{
    room: "booking_9",
    event: "room_inspected",
    payload: { bookingId: 9, inspectionTaskId: 17, inspected: true },
  }]);
});

test("room inspection publisher surfaces transport failure to its best-effort caller", () => {
  const socketServer = {
    to() {
      return { emit: () => { throw new Error("transport unavailable"); } };
    },
  };
  assert.throws(
    () => publishRoomInspected({ bookingId: 9, inspectionTaskId: 17 }, socketServer),
    /transport unavailable/,
  );
});

test("inspection publication remains post-commit best effort", async () => {
  const source = await readFile(new URL("../src/controllers/housekeeping.controller.js", import.meta.url), "utf8");
  assert.match(source, /publishRoomInspected\(\{\s*bookingId:\s*result\.task\.bookingId,\s*inspectionTaskId:\s*result\.task\.id,\s*\}\)/);
  assert.ok(source.indexOf("publishRoomInspected({") > source.indexOf("await updateHousekeepingTask"));
  assert.match(source, /if \(result\.inspectionCompleted\)[\s\S]*catch[\s\S]*logger\.warn/);
  assert.doesNotMatch(source, /getIO|io\.to|\.emit\(|booking_/);
});
