import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { app } from "../src/app.js";
import { prisma } from "../src/config/prisma.js";
import { createAccessToken } from "../src/services/auth-token.service.js";
import { cancelBooking } from "../src/services/booking/cancel.service.js";
import { checkOutBooking } from "../src/services/booking/stay.service.js";
import { updatePaymentStatus } from "../src/services/payment/payment.service.js";

const LIVE = process.env.RUN_LIVE_INVOICE_ITEM_TESTS === "1";
const prefix = `PHASE84_${Date.now()}`;
const money = (value) => new Prisma.Decimal(value);

test("live MySQL InvoiceItem HTTP mutations serialize and preserve invariants", { skip: !LIVE }, async () => {
  let server;
  let baseUrl;
  let token;
  let staffUser;
  let roomType;
  const rooms = [];
  const bookings = [];
  const services = [];

  async function request(method, path, body, requestToken = token) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${requestToken}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  }

  async function createCase(label, { bookingStatus = "CONFIRMED", invoiceStatus = "ACTIVE", roomStatus = "VACANT_CLEAN" } = {}) {
    const room = await prisma.room.create({
      data: { name: `${prefix}_${label}_ROOM`, roomTypeId: roomType.id, status: roomStatus },
    });
    rooms.push(room.id);
    const booking = await prisma.booking.create({
      data: {
        bookingCode: `${prefix}_${label}_BOOK`, roomId: room.id,
        checkIn: new Date("2026-10-01T00:00:00.000Z"),
        checkOut: new Date("2026-10-02T00:00:00.000Z"),
        fullName: `${prefix} Guest`, phone: "0900000000", guestType: "OTHER",
        status: bookingStatus,
        invoice: {
          create: {
            invoiceCode: `${prefix}_${label}_INV`, status: invoiceStatus,
            subtotal: money(100), discountAmount: money(0), remainingAmount: money(100),
            discount: money(0), tax: money(0), paidAmount: money(0),
            items: { create: {
              type: "ROOM", description: "Room snapshot", quantity: 1,
              unitPrice: money(100), totalPrice: money(100),
            } },
          },
        },
      },
      include: { invoice: { include: { items: true } } },
    });
    bookings.push(booking.id);
    return booking;
  }

  async function invoiceState(id) {
    return prisma.invoice.findUnique({
      where: { id }, include: { items: true, payments: true },
    });
  }

  try {
    staffUser = await prisma.user.create({
      data: {
        fullName: `${prefix} Staff`, email: `${prefix.toLowerCase()}@example.test`,
        phone: "0911111111", passwordHash: "not-used", type: "STAFF",
        staff: { create: { position: "RECEPTION", isAdmin: false } },
      },
      include: { staff: true },
    });
    token = createAccessToken(staffUser);
    roomType = await prisma.roomType.create({
      data: { name: `${prefix}_TYPE`, capacity: 2, basePrice: money(100) },
    });
    services.push(await prisma.service.create({ data: {
      name: `${prefix}_SERVICE`, description: "service snapshot", price: money(25), type: "SERVICE",
    } }));
    services.push(await prisma.service.create({ data: {
      name: `${prefix}_FEE`, description: "fee snapshot", price: money(10), type: "EXTRA_FEE",
    } }));
    services.push(await prisma.service.create({ data: {
      name: `${prefix}_INACTIVE`, price: money(5), type: "SERVICE", isActive: false,
    } }));

    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    const basic = await createCase("BASIC");
    const serviceCreate = await request("POST", `/api/staff/invoices/${basic.invoice.id}/invoice-items`, { serviceId: services[0].id, price: 1 });
    assert.equal(serviceCreate.status, 200);
    const feeCreate = await request("POST", `/api/staff/invoices/${basic.invoice.id}/invoice-items`, { serviceId: services[1].id });
    assert.equal(feeCreate.status, 200);
    await request("POST", `/api/staff/invoices/${basic.invoice.id}/invoice-items`, { serviceId: services[0].id });
    let state = await invoiceState(basic.invoice.id);
    const serviceItem = state.items.find((item) => item.serviceId === services[0].id);
    const feeItem = state.items.find((item) => item.serviceId === services[1].id);
    assert.equal(serviceItem.type, "SERVICE");
    assert.equal(serviceItem.quantity, 2);
    assert.ok(serviceItem.unitPrice.equals(25));
    assert.ok(serviceItem.totalPrice.equals(50));
    assert.equal(feeItem.type, "FEE");
    assert.ok(state.subtotal.equals(160));
    assert.ok(state.remainingAmount.equals(160));
    assert.equal(state.status, "ACTIVE");

    const concurrent = await createCase("CONCURRENT_NEW");
    const newResponses = await Promise.all([
      request("POST", `/api/staff/invoices/${concurrent.invoice.id}/invoice-items`, { serviceId: services[0].id }),
      request("POST", `/api/staff/invoices/${concurrent.invoice.id}/invoice-items`, { serviceId: services[0].id }),
    ]);
    assert.deepEqual(newResponses.map((value) => value.status), [200, 200]);
    state = await invoiceState(concurrent.invoice.id);
    let matches = state.items.filter((item) => item.serviceId === services[0].id);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].quantity, 2);

    const concurrentExisting = await createCase("CONCURRENT_EXISTING");
    await request("POST", `/api/staff/invoices/${concurrentExisting.invoice.id}/invoice-items`, { serviceId: services[0].id });
    await Promise.all([
      request("POST", `/api/staff/invoices/${concurrentExisting.invoice.id}/invoice-items`, { serviceId: services[0].id }),
      request("POST", `/api/staff/invoices/${concurrentExisting.invoice.id}/invoice-items`, { serviceId: services[0].id }),
    ]);
    state = await invoiceState(concurrentExisting.invoice.id);
    assert.equal(state.items.find((item) => item.serviceId === services[0].id).quantity, 3);

    const patchPost = await createCase("PATCH_POST");
    await request("POST", `/api/staff/invoices/${patchPost.invoice.id}/invoice-items`, { serviceId: services[0].id });
    state = await invoiceState(patchPost.invoice.id);
    const patchPostId = state.items.find((item) => item.serviceId === services[0].id).id;
    const patchPostResponses = await Promise.all([
      request("PATCH", `/api/staff/invoices/invoice-items/${patchPostId}`, { quantity: 5 }),
      request("POST", `/api/staff/invoices/${patchPost.invoice.id}/invoice-items`, { serviceId: services[0].id }),
    ]);
    assert.deepEqual(patchPostResponses.map((value) => value.status), [200, 200]);
    state = await invoiceState(patchPost.invoice.id);
    const patchPostQuantity = state.items.find((item) => item.id === patchPostId).quantity;
    assert.ok([5, 6].includes(patchPostQuantity));

    const deletePatch = await createCase("DELETE_PATCH");
    await request("POST", `/api/staff/invoices/${deletePatch.invoice.id}/invoice-items`, { serviceId: services[0].id });
    state = await invoiceState(deletePatch.invoice.id);
    const deleteId = state.items.find((item) => item.serviceId === services[0].id).id;
    const deletePatchResponses = await Promise.all([
      request("DELETE", `/api/staff/invoices/invoice-items/${deleteId}`),
      request("PATCH", `/api/staff/invoices/invoice-items/${deleteId}`, { quantity: 4 }),
    ]);
    assert.ok(deletePatchResponses.some((value) => value.status === 200));
    assert.ok(deletePatchResponses.every((value) => [200, 404].includes(value.status)));
    assert.equal((await invoiceState(deletePatch.invoice.id)).items.some((item) => item.id === deleteId), false);

    for (const invoiceStatus of ["DONE", "CANCELLED"]) {
      const terminal = await createCase(`TERMINAL_${invoiceStatus}`, { invoiceStatus });
      const roomItemId = terminal.invoice.items[0].id;
      for (const response of [
        await request("POST", `/api/staff/invoices/${terminal.invoice.id}/invoice-items`, { serviceId: services[0].id }),
        await request("PATCH", `/api/staff/invoices/invoice-items/${roomItemId}`, { quantity: 2 }),
        await request("DELETE", `/api/staff/invoices/invoice-items/${roomItemId}`),
      ]) assert.equal(response.status, 409);
      assert.equal((await request("PATCH", `/api/admin/invoices/${terminal.invoice.id}`, {
        services: [{ serviceId: services[0].id, quantity: 1 }],
      })).status, 409);
      assert.equal((await invoiceState(terminal.invoice.id)).items.length, 1);
    }

    const validation = await createCase("VALIDATION");
    assert.equal((await request("POST", `/api/staff/invoices/${validation.invoice.id}/invoice-items`, { serviceId: 2147483647 })).status, 404);
    assert.equal((await request("POST", `/api/staff/invoices/${validation.invoice.id}/invoice-items`, { serviceId: services[2].id })).status, 409);
    for (const quantity of [0, -1, 1.5, "garbage"]) {
      assert.equal((await request("PATCH", `/api/staff/invoices/invoice-items/${validation.invoice.items[0].id}`, { quantity })).status, 400);
    }
    assert.equal((await request("DELETE", `/api/staff/invoices/invoice-items/${validation.invoice.items[0].id}`)).status, 409);

    const snapshot = await createCase("SNAPSHOT");
    await request("POST", `/api/staff/invoices/${snapshot.invoice.id}/invoice-items`, { serviceId: services[0].id });
    await prisma.staff.update({ where: { id: staffUser.staff.id }, data: { isAdmin: true } });
    assert.equal((await request("PATCH", `/api/admin/services/${services[0].id}`, { basePrice: 40 })).status, 200);
    state = await invoiceState(snapshot.invoice.id);
    const snapshotItem = state.items.find((item) => item.serviceId === services[0].id);
    await request("PATCH", `/api/staff/invoices/invoice-items/${snapshotItem.id}`, { quantity: 3 });
    const preserved = (await invoiceState(snapshot.invoice.id)).items.find((item) => item.id === snapshotItem.id);
    assert.ok(preserved.unitPrice.equals(25));
    assert.ok(preserved.totalPrice.equals(75));

    const legacy = await createCase("LEGACY");
    const legacyResponse = await request("PATCH", `/api/admin/invoices/${legacy.invoice.id}`, {
      services: [{ serviceId: services[1].id, quantity: 2, price: 1 }], removeItemIds: [],
    });
    assert.equal(legacyResponse.status, 200);
    assert.equal(legacyResponse.body.data.status, "ACTIVE");
    const legacyState = await invoiceState(legacy.invoice.id);
    const legacyFee = legacyState.items.find((item) => item.serviceId === services[1].id);
    assert.ok(legacyFee.unitPrice.equals(10));
    assert.ok(legacyFee.totalPrice.equals(20));
    assert.equal((await request("PATCH", `/api/admin/invoices/${legacy.invoice.id}`, { services: [{ serviceId: services[1].id, quantity: 0 }] })).status, 400);
    assert.equal((await request("PATCH", `/api/admin/invoices/${legacy.invoice.id}`, { services: [{ serviceId: services[2].id, quantity: 1 }] })).status, 409);
    assert.equal((await request("PATCH", `/api/admin/invoices/${legacy.invoice.id}`, { services: [{ serviceId: 2147483647, quantity: 1 }] })).status, 404);
    assert.equal((await request("PATCH", `/api/admin/invoices/${legacy.invoice.id}`, { removeItemIds: [legacy.invoice.items[0].id] })).status, 409);

    const paymentRace = await createCase("PAYMENT_RACE", { bookingStatus: "PENDING", invoiceStatus: "PENDING" });
    const payment = await prisma.payment.create({ data: {
      invoiceId: paymentRace.invoice.id, type: "ROOM_PAYMENT", amount: money(50),
      method: "CASH", status: "PENDING", expiredAt: new Date(Date.now() + 600000),
    } });
    await Promise.all([
      request("POST", `/api/staff/invoices/${paymentRace.invoice.id}/invoice-items`, { serviceId: services[1].id }),
      updatePaymentStatus(prisma, payment.id, "SUCCESS"),
    ]);
    state = await invoiceState(paymentRace.invoice.id);
    assert.ok(state.subtotal.equals(110));
    assert.ok(state.paidAmount.equals(50));
    assert.ok(state.remainingAmount.equals(60));

    const cancelRace = await createCase("CANCEL_RACE");
    const cancelResults = await Promise.allSettled([
      request("POST", `/api/staff/invoices/${cancelRace.invoice.id}/invoice-items`, { serviceId: services[1].id }),
      cancelBooking(prisma, { bookingId: cancelRace.id, actorId: staffUser.id, body: { reason: "Phase 8.4" }, staffCancel: true }),
    ]);
    assert.ok(cancelResults.every((value) => value.status === "fulfilled"));
    state = await invoiceState(cancelRace.invoice.id);
    assert.equal(state.status, "CANCELLED");

    const checkoutRace = await createCase("CHECKOUT_RACE", { bookingStatus: "CHECKED_IN", roomStatus: "OCCUPIED_CLEAN" });
    await prisma.payment.create({ data: {
      invoiceId: checkoutRace.invoice.id, type: "ROOM_PAYMENT", amount: money(1000),
      method: "CASH", status: "SUCCESS", paidAt: new Date(),
    } });
    await prisma.housekeepingTask.create({ data: {
      bookingId: checkoutRace.id, roomId: checkoutRace.roomId, type: "INSPECTION",
      status: "DONE", workDate: new Date(),
    } });
    const checkoutResults = await Promise.allSettled([
      request("POST", `/api/staff/invoices/${checkoutRace.invoice.id}/invoice-items`, { serviceId: services[1].id }),
      checkOutBooking(prisma, checkoutRace.id),
    ]);
    assert.ok(checkoutResults.every((value) => value.status === "fulfilled"));
    state = await invoiceState(checkoutRace.invoice.id);
    assert.equal(state.status, "DONE");

    const fixtureInvoices = await prisma.invoice.findMany({
      where: { invoiceCode: { startsWith: prefix } }, include: { items: true },
    });
    for (const invoice of fixtureInvoices) {
      for (const item of invoice.items) {
        assert.ok(item.quantity > 0);
        assert.ok(item.totalPrice.equals(item.unitPrice.times(item.quantity)));
      }
    }
    assert.equal(await prisma.providerEvent.count({ where: { payment: { invoice: { invoiceCode: { startsWith: prefix } } } } }), 0);
    assert.equal(await prisma.payment.count({ where: { invoice: { invoiceCode: { startsWith: prefix } }, type: "REFUND" } }), 0);
    console.log(JSON.stringify({ phase: "8.4", patchPostQuantity, deletePatchStatuses: deletePatchResponses.map((value) => value.status) }));
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    const fixturePayments = await prisma.payment.findMany({
      where: { invoice: { invoiceCode: { startsWith: prefix } } }, select: { id: true },
    });
    if (fixturePayments.length) await prisma.providerEvent.deleteMany({ where: { paymentId: { in: fixturePayments.map((item) => item.id) } } });
    await prisma.housekeepingTask.deleteMany({ where: { booking: { bookingCode: { startsWith: prefix } } } });
    await prisma.cancelReason.deleteMany({ where: { booking: { bookingCode: { startsWith: prefix } } } });
    await prisma.payment.deleteMany({ where: { invoice: { invoiceCode: { startsWith: prefix } } } });
    await prisma.invoicePromotion.deleteMany({ where: { invoice: { invoiceCode: { startsWith: prefix } } } });
    await prisma.invoiceItem.deleteMany({ where: { invoice: { invoiceCode: { startsWith: prefix } } } });
    await prisma.invoice.deleteMany({ where: { invoiceCode: { startsWith: prefix } } });
    await prisma.booking.deleteMany({ where: { bookingCode: { startsWith: prefix } } });
    if (rooms.length) await prisma.room.deleteMany({ where: { id: { in: rooms } } });
    if (roomType) await prisma.roomType.delete({ where: { id: roomType.id } }).catch(() => {});
    if (services.length) await prisma.service.deleteMany({ where: { id: { in: services.map((item) => item.id) } } });
    if (staffUser) await prisma.user.delete({ where: { id: staffUser.id } }).catch(() => {});

    assert.equal(await prisma.booking.count({ where: { bookingCode: { startsWith: prefix } } }), 0);
    assert.equal(await prisma.invoice.count({ where: { invoiceCode: { startsWith: prefix } } }), 0);
    assert.equal(await prisma.service.count({ where: { name: { startsWith: prefix } } }), 0);
    await prisma.$disconnect();
  }
});
