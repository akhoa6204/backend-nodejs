import assert from "node:assert/strict";
import test from "node:test";
import { Prisma, PrismaClient } from "@prisma/client";

import { createExtraService, updateExtraService } from "../src/services/extra-service.service.js";
import { createInvoiceItem } from "../src/services/invoice-item.service.js";

const LIVE = process.env.RUN_LIVE_EXTRA_SERVICE_CONCURRENCY_TESTS === "1";
const prefix = `PHASE124_${Date.now()}`;
const money = (value) => new Prisma.Decimal(value);
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function gate() {
  let open;
  return { promise: new Promise((resolve) => { open = resolve; }), open };
}

test("live MySQL Service serialization preserves snapshots and proves active-name policy gap", { skip: !LIVE }, async () => {
  const prisma = new PrismaClient();
  const locker = new PrismaClient();
  const serviceIds = [];
  const bookingIds = [];
  const roomIds = [];
  let roomTypeId;

  async function makeService(label, overrides = {}) {
    const value = await prisma.service.create({ data: {
      name: `${prefix}_${label}`, description: `${label} description`,
      price: money("10.00"), type: "SERVICE", ...overrides,
    } });
    serviceIds.push(value.id);
    return value;
  }

  async function makeInvoiceCase(label) {
    const room = await prisma.room.create({ data: {
      name: `${prefix}_${label}_ROOM`, roomTypeId, status: "VACANT_CLEAN",
    } });
    roomIds.push(room.id);
    const booking = await prisma.booking.create({
      data: {
        bookingCode: `${prefix}_${label}_BOOK`, roomId: room.id,
        checkIn: new Date("2026-10-01T00:00:00.000Z"),
        checkOut: new Date("2026-10-02T00:00:00.000Z"),
        fullName: "Phase 12.4 Fixture", phone: "0900000000", guestType: "OTHER",
        status: "CONFIRMED",
        invoice: { create: {
          invoiceCode: `${prefix}_${label}_INV`, status: "ACTIVE",
          subtotal: money(100), discountAmount: money(0), remainingAmount: money(100),
          discount: money(0), tax: money(0), paidAmount: money(0),
          items: { create: {
            type: "ROOM", description: "Room snapshot", quantity: 1,
            unitPrice: money(100), totalPrice: money(100),
          } },
        } },
      },
      include: { invoice: true },
    });
    bookingIds.push(booking.id);
    return booking;
  }

  try {
    roomTypeId = (await prisma.roomType.create({ data: {
      name: `${prefix}_TYPE`, capacity: 2, basePrice: money(100),
    } })).id;

    // Missing-row check-then-create can commit two active rows.
    const createName = `${prefix}_DUPLICATE_CREATE`;
    const createBarrier = gate();
    let createChecks = 0;
    const controlledCreate = () => prisma.$transaction(async (tx) => {
      const duplicate = await tx.service.findFirst({ where: { name: createName, isActive: true } });
      assert.equal(duplicate, null);
      createChecks += 1;
      if (createChecks === 2) createBarrier.open();
      await createBarrier.promise;
      const row = await tx.service.create({ data: {
        name: createName, description: "race", price: money(1), type: "SERVICE",
      } });
      serviceIds.push(row.id);
    }, { isolationLevel: "ReadCommitted" });
    await Promise.all([controlledCreate(), controlledCreate()]);
    assert.equal(await prisma.service.count({ where: { name: createName, isActive: true } }), 2);

    // Locking different target rows does not serialize a missing rename target.
    const renameA = await makeService("RENAME_A");
    const renameB = await makeService("RENAME_B");
    const renameTarget = `${prefix}_RENAME_TARGET`;
    const renameBarrier = gate();
    let renameChecks = 0;
    const controlledRename = (id) => prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Service WHERE id = ${id} FOR UPDATE`;
      const duplicate = await tx.service.findFirst({ where: {
        name: renameTarget, isActive: true, id: { not: id },
      } });
      assert.equal(duplicate, null);
      renameChecks += 1;
      if (renameChecks === 2) renameBarrier.open();
      await renameBarrier.promise;
      await tx.service.update({ where: { id }, data: { name: renameTarget } });
    }, { isolationLevel: "ReadCommitted" });
    await Promise.all([controlledRename(renameA.id), controlledRename(renameB.id)]);
    assert.equal(await prisma.service.count({ where: { name: renameTarget, isActive: true } }), 2);

    // Different names remain independently creatable.
    const different = await Promise.all([
      createExtraService(prisma, { name: `${prefix}_DIFF_A`, description: "A", basePrice: 1, type: "SERVICE" }),
      createExtraService(prisma, { name: `${prefix}_DIFF_B`, description: "B", basePrice: 1, type: "SERVICE" }),
    ]);
    serviceIds.push(...different.map((item) => item.id));

    // Service admin mutation waits for the same Service row authority.
    const adminService = await makeService("ADMIN_LOCK");
    const adminLocked = gate();
    const releaseAdmin = gate();
    const holder = locker.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Service WHERE id = ${adminService.id} FOR UPDATE`;
      adminLocked.open();
      await releaseAdmin.promise;
    }, { isolationLevel: "ReadCommitted", timeout: 10000 });
    await adminLocked.promise;
    let adminSettled = false;
    const adminUpdate = updateExtraService(prisma, adminService.id, { description: "serialized" })
      .finally(() => { adminSettled = true; });
    await delay(150);
    assert.equal(adminSettled, false);
    releaseAdmin.open();
    await Promise.all([holder, adminUpdate]);

    // Update commits before InvoiceItem's Service lock: the complete new state is snapshotted.
    const updateService = await makeService("SNAPSHOT_UPDATE");
    const updateBooking = await makeInvoiceCase("SNAPSHOT_UPDATE");
    const updateLocked = gate();
    const releaseUpdate = gate();
    const updateHolder = locker.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Service WHERE id = ${updateService.id} FOR UPDATE`;
      await tx.service.update({ where: { id: updateService.id }, data: {
        name: `${prefix}_UPDATED`, description: "updated", price: money("42.75"), type: "EXTRA_FEE",
      } });
      updateLocked.open();
      await releaseUpdate.promise;
    }, { isolationLevel: "ReadCommitted", timeout: 10000 });
    await updateLocked.promise;
    const itemAfterUpdate = createInvoiceItem(prisma, {
      invoiceId: updateBooking.invoice.id, serviceId: updateService.id,
    });
    await delay(150);
    releaseUpdate.open();
    await Promise.all([updateHolder, itemAfterUpdate]);
    const updatedItem = await prisma.invoiceItem.findFirst({ where: {
      invoiceId: updateBooking.invoice.id, serviceId: updateService.id,
    } });
    assert.equal(updatedItem.description, `${prefix}_UPDATED`);
    assert.equal(updatedItem.type, "FEE");
    assert.equal(updatedItem.unitPrice.toFixed(2), "42.75");

    // Delete commits first: waiting InvoiceItem re-reads inactive state and fails.
    const deleteService = await makeService("SNAPSHOT_DELETE");
    const deleteBooking = await makeInvoiceCase("SNAPSHOT_DELETE");
    const deleteLocked = gate();
    const releaseDelete = gate();
    const deleteHolder = locker.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Service WHERE id = ${deleteService.id} FOR UPDATE`;
      await tx.service.update({ where: { id: deleteService.id }, data: { isActive: false } });
      deleteLocked.open();
      await releaseDelete.promise;
    }, { isolationLevel: "ReadCommitted", timeout: 10000 });
    await deleteLocked.promise;
    const itemAfterDelete = createInvoiceItem(prisma, {
      invoiceId: deleteBooking.invoice.id, serviceId: deleteService.id,
    });
    await delay(150);
    releaseDelete.open();
    await deleteHolder;
    await assert.rejects(itemAfterDelete, { code: "SERVICE_INACTIVE" });
    assert.equal(await prisma.invoiceItem.count({ where: {
      invoiceId: deleteBooking.invoice.id, serviceId: deleteService.id,
    } }), 0);

    // Same-Service updates serialize; no mixed row state or deadlock escapes.
    const same = await makeService("TWO_UPDATES");
    await Promise.all([
      updateExtraService(prisma, same.id, { name: `${prefix}_FINAL_A`, description: "A", basePrice: 11, type: "SERVICE" }),
      updateExtraService(prisma, same.id, { name: `${prefix}_FINAL_B`, description: "B", basePrice: 22, type: "EXTRA_FEE" }),
    ]);
    const final = await prisma.service.findUnique({ where: { id: same.id } });
    assert.ok([
      `${prefix}_FINAL_A|A|11.00|SERVICE`,
      `${prefix}_FINAL_B|B|22.00|EXTRA_FEE`,
    ].includes(`${final.name}|${final.description}|${final.price.toFixed(2)}|${final.type}`));

    console.log(JSON.stringify({
      phase: "12.4", duplicateCreateCount: 2, duplicateRenameCount: 2,
      updateSnapshot: "UPDATED", deleteSnapshot: "REJECTED_INACTIVE",
      adminMutationWaited: true, deadlock: false,
    }));
  } finally {
    await prisma.invoiceItem.deleteMany({ where: { invoice: { invoiceCode: { startsWith: prefix } } } });
    await prisma.invoice.deleteMany({ where: { invoiceCode: { startsWith: prefix } } });
    await prisma.booking.deleteMany({ where: { bookingCode: { startsWith: prefix } } });
    if (roomIds.length) await prisma.room.deleteMany({ where: { id: { in: roomIds } } });
    if (roomTypeId) await prisma.roomType.delete({ where: { id: roomTypeId } }).catch(() => {});
    await prisma.service.deleteMany({ where: { name: { startsWith: prefix } } });
    assert.equal(await prisma.booking.count({ where: { bookingCode: { startsWith: prefix } } }), 0);
    assert.equal(await prisma.invoice.count({ where: { invoiceCode: { startsWith: prefix } } }), 0);
    assert.equal(await prisma.service.count({ where: { name: { startsWith: prefix } } }), 0);
    await Promise.all([prisma.$disconnect(), locker.$disconnect()]);
  }
});
