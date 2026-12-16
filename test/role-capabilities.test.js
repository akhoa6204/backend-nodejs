import assert from "node:assert/strict";
import test from "node:test";
import { CAPABILITIES, ROLE_PERMISSIONS, capabilityMatrix } from "../src/constants/permissions.js";
import { staffSettingsRouter } from "../src/routes/setting.routes.js";

test("capabilities name real permissions", () => {
  const all = new Set(ROLE_PERMISSIONS.ADMIN);
  for (const capability of CAPABILITIES) {
    if (capability.full) assert.ok(all.has(capability.full), capability.full);
    if (capability.read) assert.ok(all.has(capability.read), capability.read);
  }
});

test("matrix follows the role permissions", () => {
  const byKey = Object.fromEntries(capabilityMatrix().map((row) => [row.key, row.access]));
  assert.deepEqual(byKey.FRONT_OFFICE, { MANAGER: "FULL", RECEPTIONIST: "FULL", HOUSEKEEPING: "NONE" });
  assert.deepEqual(byKey.REFUND, { MANAGER: "FULL", RECEPTIONIST: "NONE", HOUSEKEEPING: "NONE" });
  assert.deepEqual(byKey.SERVICES, { MANAGER: "FULL", RECEPTIONIST: "READ", HOUSEKEEPING: "NONE" });
  assert.deepEqual(byKey.PRICING, { MANAGER: "FULL", RECEPTIONIST: "READ", HOUSEKEEPING: "NONE" });
  assert.deepEqual(byKey.MAINTENANCE, { MANAGER: "FULL", RECEPTIONIST: "FULL", HOUSEKEEPING: "READ" });
  assert.deepEqual(byKey.REPORTS, { MANAGER: "FULL", RECEPTIONIST: "NONE", HOUSEKEEPING: "NONE" });
  assert.deepEqual(byKey.OWN_SHIFTS, { MANAGER: "FULL", RECEPTIONIST: "FULL", HOUSEKEEPING: "FULL" });
});

test("roles route is before the group routes", () => {
  const paths = staffSettingsRouter.stack.map((layer) => layer.route.path);
  assert.equal(paths[1], "/roles");
});
