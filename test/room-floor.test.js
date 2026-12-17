import assert from "node:assert/strict";
import test from "node:test";
import { resolveRoomFloor } from "../src/services/room.service.js";

test("floor comes from the body or from a numeric room name", () => {
  assert.equal(resolveRoomFloor(5, "A1"), 5);
  assert.equal(resolveRoomFloor(undefined, "301"), 3);
  assert.equal(resolveRoomFloor(undefined, "1205"), 12);
  assert.equal(resolveRoomFloor(undefined, "Villa A"), undefined);
  assert.equal(resolveRoomFloor(null, "301"), null);
  assert.throws(() => resolveRoomFloor(1.5, "301"), (error) => error.code === "INVALID_FLOOR");
});
