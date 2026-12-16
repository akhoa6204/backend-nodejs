import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "../src/config/prisma.js";
import { createShiftAssignment, deleteShiftAssignment } from "../src/services/shift.service.js";
import { confirmShiftImport } from "../src/services/shift-import.service.js";

const live = process.env.RUN_LIVE_SHIFT_TESTS === "1" ? test : test.skip;
const at = (value) => new Date(`1970-01-01T${value}.000Z`);
const date = (day) => new Date(`2098-10-${String(day).padStart(2, "0")}T00:00:00.000Z`);
const statuses = (values) => values.map((value) => value.status === "fulfilled" ? "OK" : value.reason?.status).sort();

live("Phase 10.6 live MySQL Staff serialization matrix", async () => {
  const marker = `phase106-${Date.now()}`;
  const users = [];
  const staffs = [];
  const shifts = [];
  try {
    for (const suffix of ["a", "b"]) {
      const user = await prisma.user.create({ data: { fullName: `Phase 10.6 ${suffix}`, email: `${marker}-${suffix}@example.invalid`,
        passwordHash: "not-a-login", type: "STAFF", isActive: true } });
      users.push(user);
      staffs.push(await prisma.staff.create({ data: { userId: user.id, position: "HOUSEKEEPING" } }));
    }
    for (const [code, start, end] of [["A","08:00:00","16:00:00"],["B","12:00:00","20:00:00"],["C","16:00:00","22:00:00"]])
      shifts.push(await prisma.shift.create({ data: { code: `${marker}-${code}`, name: `${marker}-${code}`, startTime: at(start), endTime: at(end) } }));
    const [a, b, c] = shifts;
    const manual = (staffId, shiftId, day) => createShiftAssignment({ staffId, shiftId, workDate: date(day) });
    const importRows = (...rows) => rows.map(([email, shiftCode, day], index) => ({ rowNumber: index + 2, email, shiftCode, workDate: `2098-10-${String(day).padStart(2, "0")}` }));

    let result = await Promise.allSettled([manual(staffs[0].id, a.id, 1), manual(staffs[0].id, a.id, 1)]);
    assert.deepEqual(statuses(result), [409, "OK"]); assert.equal(await prisma.staffShiftAssignment.count({ where: { staffId: staffs[0].id, workDate: date(1) } }), 1);

    result = await Promise.allSettled([manual(staffs[0].id, a.id, 2), manual(staffs[0].id, b.id, 2)]);
    assert.deepEqual(statuses(result), [409, "OK"]); assert.equal(await prisma.staffShiftAssignment.count({ where: { staffId: staffs[0].id, workDate: date(2) } }), 1);

    result = await Promise.allSettled([manual(staffs[0].id, a.id, 3), manual(staffs[0].id, c.id, 3)]);
    assert.deepEqual(statuses(result), ["OK", "OK"]);

    result = await Promise.allSettled([
      confirmShiftImport(importRows([users[0].email, a.code, 4])),
      confirmShiftImport(importRows([users[0].email, b.code, 4])),
    ]);
    assert.deepEqual(statuses(result), [400, "OK"]); assert.equal(await prisma.staffShiftAssignment.count({ where: { staffId: staffs[0].id, workDate: date(4) } }), 1);

    result = await Promise.allSettled([
      manual(staffs[0].id, a.id, 5),
      confirmShiftImport(importRows([users[0].email, b.code, 5])),
    ]);
    assert.deepEqual(statuses(result), [400, "OK"]); assert.equal(await prisma.staffShiftAssignment.count({ where: { staffId: staffs[0].id, workDate: date(5) } }), 1);

    result = await Promise.allSettled([
      confirmShiftImport(importRows([users[0].email, a.code, 6], [users[1].email, a.code, 6])),
      confirmShiftImport(importRows([users[1].email, c.code, 6], [users[0].email, c.code, 6])),
    ]);
    assert.deepEqual(statuses(result), ["OK", "OK"]);

    const removable = await manual(staffs[0].id, a.id, 7);
    result = await Promise.allSettled([deleteShiftAssignment(removable.id), deleteShiftAssignment(removable.id)]);
    assert.deepEqual(statuses(result), [404, "OK"]);
  } finally {
    if (staffs.length) await prisma.staffShiftAssignment.deleteMany({ where: { staffId: { in: staffs.map((item) => item.id) } } });
    if (staffs.length) await prisma.staff.deleteMany({ where: { id: { in: staffs.map((item) => item.id) } } });
    if (users.length) await prisma.user.deleteMany({ where: { id: { in: users.map((item) => item.id) } } });
    if (shifts.length) await prisma.shift.deleteMany({ where: { id: { in: shifts.map((item) => item.id) } } });
  }
});
