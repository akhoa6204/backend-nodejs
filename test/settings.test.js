import assert from "node:assert/strict";
import test from "node:test";

import { getGroup, getPublic, updateGroup } from "../src/controllers/setting.controller.js";
import { permissionsForRole } from "../src/constants/permissions.js";
import { prisma } from "../src/config/prisma.js";
import { adminSettingsRouter, publicSettingsRouter, staffSettingsRouter } from "../src/routes/setting.routes.js";
import { calculateTaxAndFees, getAllSettings, getSettingGroup, updateSettingGroup } from "../src/services/setting.service.js";
import { SETTING_DEFAULTS, SETTING_GROUPS, validateSettingGroup } from "../src/validators/setting.validator.js";

const response = () => {
  const state = { status: null, body: null };
  return {
    state,
    locals: {},
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
};

/** In-memory stand-in for prisma.setting. */
const fakeClient = (rows = {}) => {
  const store = new Map(Object.entries(rows));
  const upserts = [];
  return {
    store,
    upserts,
    setting: {
      findMany: async () => [...store].map(([key, value]) => ({ key, value })),
      findUnique: async ({ where }) => (store.has(where.key) ? { key: where.key, value: store.get(where.key) } : null),
      upsert: async (args) => {
        upserts.push(args);
        store.set(args.where.key, args.create.value);
        return args.create;
      },
    },
  };
};

const withPrismaSetting = async (client, fn) => {
  const original = prisma.setting;
  Object.defineProperty(prisma, "setting", { value: client.setting, configurable: true, writable: true });
  try {
    await fn();
  } finally {
    Object.defineProperty(prisma, "setting", { value: original, configurable: true, writable: true });
  }
};

test("defaults pass their own validation", () => {
  for (const group of SETTING_GROUPS)
    assert.deepEqual(validateSettingGroup(group, structuredClone(SETTING_DEFAULTS[group])), SETTING_DEFAULTS[group]);
});

test("groups without a saved row fall back to defaults", async () => {
  const settings = await getAllSettings(fakeClient());
  assert.deepEqual(settings, SETTING_DEFAULTS);
});

test("saved values are merged over defaults so new keys keep working", async () => {
  const client = fakeClient({ bookingPolicy: { checkInTime: "13:00", lateCheckOut: { feePercent: 30 } } });
  const policy = await getSettingGroup("bookingPolicy", client);
  assert.equal(policy.checkInTime, "13:00");
  assert.equal(policy.checkOutTime, SETTING_DEFAULTS.bookingPolicy.checkOutTime);
  assert.deepEqual(policy.lateCheckOut, { ...SETTING_DEFAULTS.bookingPolicy.lateCheckOut, feePercent: 30 });
});

test("partial update saves the whole validated group with the editor id", async () => {
  const client = fakeClient();
  const result = await updateSettingGroup("taxFee", { vatPercent: 10 }, { userId: 7, client });
  assert.equal(result.vatPercent, 10);
  assert.equal(result.serviceChargePercent, SETTING_DEFAULTS.taxFee.serviceChargePercent);
  assert.equal(client.upserts.length, 1);
  assert.deepEqual(client.upserts[0].where, { key: "taxFee" });
  assert.equal(client.upserts[0].create.updatedById, 7);
  assert.deepEqual(client.store.get("taxFee"), result);
});

test("invalid updates are rejected before anything is saved", async () => {
  const cases = [
    ["hotel", { email: "not-an-email" }],
    ["hotel", { unknown: 1 }],
    ["bookingPolicy", { checkInTime: "25:00" }],
    ["bookingPolicy", { depositPercent: 120 }],
    ["bookingPolicy", { children: { freeUnderAge: 10, discountedUnderAge: 5 } }],
    ["taxFee", { vatBase: "SOMETHING" }],
    ["payment", { methods: { CRYPTO: true } }],
    ["payment", { cashFloat: -1 }],
    ["payment", {}],
    ["payment", []],
  ];
  for (const [group, body] of cases) {
    const client = fakeClient();
    await assert.rejects(updateSettingGroup(group, body, { client }), (error) => {
      assert.equal(error.code, "INVALID_SETTING", JSON.stringify(body));
      assert.equal(error.status, 400);
      return true;
    });
    assert.equal(client.upserts.length, 0);
  }
});

test("unknown group is a 404", async () => {
  await assert.rejects(getSettingGroup("nope", fakeClient()), (error) => {
    assert.equal(error.code, "SETTING_GROUP_NOT_FOUND");
    assert.equal(error.status, 404);
    return true;
  });
});

test("tax and fees follow the mockup example", () => {
  assert.deepEqual(calculateTaxAndFees(1_000_000), { amount: 1_000_000, serviceCharge: 50_000, vat: 84_000, total: 1_134_000 });
  assert.deepEqual(
    calculateTaxAndFees(1_000_000, { ...SETTING_DEFAULTS.taxFee, vatBase: "AMOUNT" }),
    { amount: 1_000_000, serviceCharge: 50_000, vat: 80_000, total: 1_130_000 },
  );
  assert.equal(calculateTaxAndFees(123_456).serviceCharge % 10, 0);
});

test("routes: public read is open, staff reads need SETTING_READ, admin writes need SETTING_UPDATE", () => {
  const permissionOf = (route) => route.stack.map((layer) => layer.handle).find((handle) => handle.requiredPermission)?.requiredPermission;
  const publicRoute = publicSettingsRouter.stack.find((layer) => layer.route?.path === "/public").route;
  assert.equal(permissionOf(publicRoute), undefined);
  assert.equal(publicRoute.stack.at(-1).handle, getPublic);

  for (const group of SETTING_GROUPS) {
    const read = staffSettingsRouter.stack.find((layer) => layer.route?.path === `/${group}`).route;
    const write = adminSettingsRouter.stack.find((layer) => layer.route?.path === `/${group}`).route;
    assert.equal(permissionOf(read), "SETTING_READ");
    assert.equal(permissionOf(write), "SETTING_UPDATE");
    assert.equal(read.stack.at(-1).handle, getGroup);
    assert.equal(write.stack.at(-1).handle, updateGroup);
    assert.equal(write.methods.patch, true);
  }
});

test("only admin and manager may change settings; front desk may read them", () => {
  for (const role of ["ADMIN", "MANAGER"]) assert.equal(permissionsForRole(role).includes("SETTING_UPDATE"), true, role);
  assert.equal(permissionsForRole("RECEPTIONIST").includes("SETTING_READ"), true);
  for (const role of ["RECEPTIONIST", "HOUSEKEEPING", "USER", "CUSTOMER"])
    assert.equal(permissionsForRole(role).includes("SETTING_UPDATE"), false, role);
});

test("controllers return the success envelope and map validation errors to 400", async () => {
  const client = fakeClient();
  await withPrismaSetting(client, async () => {
    const res = response();
    res.locals.settingGroup = "payment";
    await getGroup({ params: {}, user: { id: 1 } }, res);
    assert.equal(res.state.status, 200);
    assert.deepEqual(res.state.body, { success: true, message: "OK", data: SETTING_DEFAULTS.payment });

    const ok = response();
    ok.locals.settingGroup = "payment";
    await updateGroup({ body: { methods: { CARD: true } }, user: { id: 3 } }, ok);
    assert.equal(ok.state.status, 200);
    assert.equal(ok.state.body.data.methods.CARD, true);
    assert.equal(ok.state.body.data.methods.CASH, true);

    const bad = response();
    bad.locals.settingGroup = "payment";
    await updateGroup({ body: { cashFloat: "abc" }, user: { id: 3 } }, bad);
    assert.equal(bad.state.status, 400);
    assert.equal(bad.state.body.success, false);

    const pub = response();
    await getPublic({}, pub);
    assert.equal(pub.state.body.data.hotel.name, SETTING_DEFAULTS.hotel.name);
    assert.equal(pub.state.body.data.payment, undefined);
    assert.equal(pub.state.body.data.bookingPolicy.waiverRequiresApproval, undefined);
  });
});
