import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { presentHousekeepingTask } from "../src/presenters/housekeeping.presenter.js";
import {
  updateHousekeepingTask,
  updateHousekeepingTaskInTransaction,
} from "../src/services/housekeeping.service.js";

const now = new Date("2026-09-05T04:00:00.000Z");

function task(overrides = {}) {
  return {
    id: 7, roomId: 3, bookingId: null, staffId: 4, workDate: now,
    type: "CLEANING", status: "PENDING", note: null, startedAt: null,
    completedAt: null, createdAt: now, updatedAt: now,
    room: { id: 3, name: "301" },
    staff: { id: 4, position: "HOUSEKEEPING", user: { fullName: "Staff" } },
    ...overrides,
  };
}

function transactionalClient({ initialTask = task(), roomStatus = "VACANT_DIRTY", occupied = false, failRoomUpdate = false } = {}) {
  const state = { task: structuredClone(initialTask), roomStatus };
  const calls = [];
  const tx = {
    $queryRaw: async (parts, ...values) => {
      const sql = String.raw({ raw: parts }, ...values.map(() => "?")).replace(/\s+/g, " ").trim();
      calls.push(["lock", sql, values[0]]);
      return [{ id: values[0] }];
    },
    housekeepingTask: {
      findUnique: async (args) => { calls.push(["task.read", args]); return structuredClone(state.task); },
      update: async (args) => {
        calls.push(["task.update", args]);
        state.task = { ...state.task, ...args.data, updatedAt: now };
        return structuredClone(state.task);
      },
    },
    room: {
      findUnique: async (args) => { calls.push(["room.read", args]); return { id: 3, status: state.roomStatus }; },
      update: async (args) => {
        calls.push(["room.update", args]);
        if (failRoomUpdate) throw new Error("ROOM_WRITE_FAILED");
        state.roomStatus = args.data.status;
        return { id: 3, status: state.roomStatus };
      },
    },
    booking: {
      findFirst: async (args) => { calls.push(["occupancy.read", args]); return occupied ? { id: 20 } : null; },
    },
    staff: { findUnique: async ({ where }) => where.id
      ? { id: 4, position: "HOUSEKEEPING", user: { isActive: true } }
      : { id: 4 } },
  };
  const client = {
    staff: { findUnique: async () => ({ id: 4 }) },
    housekeepingTask: {
      findUnique: async ({ select }) => select && Object.keys(select).length === 3
        ? { id: state.task.id, roomId: state.task.roomId, bookingId: state.task.bookingId }
        : structuredClone(state.task),
    },
    $transaction: async (operation, options) => {
      calls.push(["transaction", options]);
      const snapshot = structuredClone(state);
      try { return await operation(tx); }
      catch (error) { state.task = snapshot.task; state.roomStatus = snapshot.roomStatus; throw error; }
    },
  };
  return { client, tx, state, calls };
}

test("completion owns one READ COMMITTED transaction and locks Booking, Room, then task", async () => {
  const value = transactionalClient({ initialTask: task({ bookingId: 12, type: "INSPECTION" }) });
  const result = await updateHousekeepingTask(value.client, {
    id: 7, input: { status: "DONE" }, authenticatedUserId: 1, now,
  });
  assert.deepEqual(value.calls[0], ["transaction", { isolationLevel: "ReadCommitted" }]);
  assert.deepEqual(value.calls.filter(([name]) => name === "lock").map((call) => call[1]), [
    "SELECT id FROM Booking WHERE id = ? FOR UPDATE",
    "SELECT id FROM Room WHERE id = ? FOR UPDATE",
    "SELECT id FROM Staff WHERE id = ? FOR UPDATE",
    "SELECT id FROM HousekeepingTask WHERE id = ? FOR UPDATE",
  ]);
  assert.equal(result.inspectionCompleted, true);
});

test("explicit assignment locks and revalidates Staff before the authoritative task read", async () => {
  const value = transactionalClient();
  await updateHousekeepingTask(value.client, {
    id: 7, input: { staffId: 4 }, authenticatedUserId: 1, now,
  });
  const locks = value.calls.filter(([name]) => name === "lock").map((call) => call[1]);
  assert.deepEqual(locks, [
    "SELECT id FROM Room WHERE id = ? FOR UPDATE",
    "SELECT id FROM Staff WHERE id = ? FOR UPDATE",
    "SELECT id FROM HousekeepingTask WHERE id = ? FOR UPDATE",
  ]);
  assert.equal(value.state.task.staffId, 4);
});

test("room-only CLEANING completion atomically produces VACANT_CLEAN", async () => {
  const value = transactionalClient();
  const result = await updateHousekeepingTask(value.client, {
    id: 7, input: { status: "DONE" }, authenticatedUserId: 1, now,
  });
  assert.equal(value.state.task.status, "DONE");
  assert.equal(value.state.task.completedAt.toISOString(), now.toISOString());
  assert.equal(value.state.task.startedAt, null);
  assert.equal(value.state.roomStatus, "VACANT_CLEAN");
  assert.equal(presentHousekeepingTask(result.task).status, "COMPLETED");
});

test("occupied-aware completion produces OCCUPIED_CLEAN", async () => {
  const value = transactionalClient({ occupied: true });
  await updateHousekeepingTask(value.client, {
    id: 7, input: { status: "DONE" }, authenticatedUserId: 1, now,
  });
  assert.equal(value.state.roomStatus, "OCCUPIED_CLEAN");
});

test("OUT_OF_SERVICE remains unchanged while task completion commits", async () => {
  const value = transactionalClient({ roomStatus: "OUT_OF_SERVICE" });
  await updateHousekeepingTask(value.client, {
    id: 7, input: { status: "DONE" }, authenticatedUserId: 1, now,
  });
  assert.equal(value.state.task.status, "DONE");
  assert.equal(value.state.roomStatus, "OUT_OF_SERVICE");
  assert.equal(value.calls.some(([name]) => name === "room.update"), false);
});

test("Room write failure rolls back the task completion", async () => {
  const value = transactionalClient({ failRoomUpdate: true });
  await assert.rejects(updateHousekeepingTask(value.client, {
    id: 7, input: { status: "DONE" }, authenticatedUserId: 1, now,
  }), /ROOM_WRITE_FAILED/);
  assert.equal(value.state.task.status, "PENDING");
  assert.equal(value.state.task.completedAt, null);
  assert.equal(value.state.roomStatus, "VACANT_DIRTY");
});

test("INSPECTION completion never mutates Room and exposes post-commit event intent", async () => {
  const value = transactionalClient({ initialTask: task({ bookingId: 12, type: "INSPECTION" }) });
  const result = await updateHousekeepingTask(value.client, {
    id: 7, input: { status: "DONE" }, authenticatedUserId: 1, now,
  });
  assert.equal(value.calls.some(([name]) => name === "room.update"), false);
  assert.equal(result.inspectionCompleted, true);
});

test("repeated completion preserves timestamp and skips Room/event side effects", async () => {
  const completedAt = new Date("2026-09-05T03:00:00.000Z");
  const value = transactionalClient({ initialTask: task({ status: "DONE", completedAt }) });
  const result = await updateHousekeepingTask(value.client, {
    id: 7, input: { status: "DONE" }, authenticatedUserId: 1, now,
  });
  assert.equal(value.state.task.completedAt.toISOString(), completedAt.toISOString());
  assert.equal(value.calls.some(([name]) => name === "room.update"), false);
  assert.equal(result.inspectionCompleted, false);
});

test("IN_PROGRESS completion preserves startedAt and backward transitions preserve history", async () => {
  const startedAt = new Date("2026-09-05T02:00:00.000Z");
  const completed = transactionalClient({ initialTask: task({ status: "IN_PROGRESS", startedAt }) });
  await updateHousekeepingTask(completed.client, {
    id: 7, input: { status: "DONE" }, authenticatedUserId: 1, now,
  });
  assert.equal(completed.state.task.startedAt.toISOString(), startedAt.toISOString());
  assert.equal(completed.state.task.completedAt.toISOString(), now.toISOString());

  const historical = new Date("2026-09-05T03:00:00.000Z");
  const backward = transactionalClient({ initialTask: task({ status: "DONE", startedAt, completedAt: historical }) });
  await updateHousekeepingTask(backward.client, {
    id: 7, input: { status: "IN_PROGRESS" }, authenticatedUserId: 1, now,
  });
  assert.equal(backward.state.task.status, "IN_PROGRESS");
  assert.equal(backward.state.task.completedAt.toISOString(), historical.toISOString());
  assert.equal(backward.state.roomStatus, "VACANT_DIRTY");
});

test("post-lock task state is authoritative and scope changes fail closed", async () => {
  const value = transactionalClient();
  await assert.rejects(updateHousekeepingTaskInTransaction(value.tx, {
    locator: { id: 7, roomId: 99, bookingId: null }, input: { status: "DONE" },
    authenticatedUserId: 1, now,
  }), { code: "TASK_CONFLICT" });
  assert.equal(value.calls.some(([name]) => name === "task.update"), false);
});

test("controller emits inspection only after awaited transaction and keeps socket failure best-effort", async () => {
  const source = await readFile(new URL("../src/controllers/housekeeping.controller.js", import.meta.url), "utf8");
  const transactionIndex = source.indexOf("await updateHousekeepingTask");
  const publishIndex = source.indexOf("publishRoomInspected({");
  assert.ok(transactionIndex >= 0 && publishIndex > transactionIndex);
  assert.match(source, /if \(result\.inspectionCompleted\)[\s\S]*try[\s\S]*publishRoomInspected[\s\S]*catch[\s\S]*logger\.warn/);
  assert.doesNotMatch(source, /getIO|io\.to|\.emit\(|booking_/);
  assert.doesNotMatch(source, /res\.(?:json|send)\s*\(|res\.status\([^)]*\)\.json/);
});
