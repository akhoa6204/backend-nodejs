import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma.js";
import * as adminRoomTypes from "../src/controllers/room-type-admin.controller.js";
import * as publicRoomTypes from "../src/controllers/room-type.controller.js";
import { roomTypeAdminRoute, roomTypeRoute, roomTypeStaffRoute } from "../src/routes/room-type.routes.js";
import { setCloudinaryClientForTests } from "../src/integrations/cloudinary.js";
import { swaggerSpec } from "../src/docs/swagger.js";

const targets = [
  ["roomType", "findFirst"], ["roomType", "findMany"], ["roomType", "count"],
  ["roomType", "create"], ["roomType", "update"],
  ["roomTypeAmenity", "createMany"], ["roomTypeAmenity", "deleteMany"],
  ["roomTypeImage", "createMany"], ["roomTypeImage", "deleteMany"],
  ["roomTypeImage", "findMany"], ["roomTypeImage", "updateMany"], ["roomTypeImage", "update"],
  ["amenity", "count"], ["room", "count"], ["room", "findFirst"],
  ["promotion", "findFirst"], ["promotion", "findMany"],
];
const originals = {};
let originalTransaction;
let cloudinaryUploads;
let cloudinaryDeletes;

test.beforeEach(() => {
  for (const [model, method] of targets) originals[`${model}.${method}`] = prisma[model][method];
  originalTransaction = prisma.$transaction;
  prisma.$transaction = async (callback) => callback(prisma);
  process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  cloudinaryUploads = [];
  cloudinaryDeletes = [];
  setCloudinaryClientForTests({
    config() {},
    uploader: {
      upload_stream(_options, callback) {
        return {
          end(buffer) {
            const index = cloudinaryUploads.push(buffer);
            callback(null, {
              secure_url: `https://res.cloudinary.com/test-cloud/image/upload/room-types/image-${index}.jpg`,
              public_id: `room-types/image-${index}`,
            });
          },
        };
      },
      async destroy(publicId) { cloudinaryDeletes.push(publicId); },
    },
  });
});
test.afterEach(() => {
  for (const [model, method] of targets) prisma[model][method] = originals[`${model}.${method}`];
  prisma.$transaction = originalTransaction;
  setCloudinaryClientForTests();
});

const complete = {
  id: 1, name: "Deluxe", description: "Sea view", capacity: 2,
  basePrice: 100, isActive: true,
  amenities: [{ amenity: { id: 1, code: "WIFI", label: "Wi-Fi" } }],
  images: [{ id: 10, url: "/uploads/room-types/a.jpg", alt: "a.jpg", isPrimary: true }],
};

function response() {
  const state = {};
  return { state, status(code) { state.status = code; return this; }, json(body) { state.body = body; return this; } };
}
async function invoke(handler, { body = {}, params = {}, query = {}, files = [] } = {}) {
  const res = response();
  await handler({ body, params, query, files, protocol: "http", get: () => "localhost:3001" }, res);
  return res.state;
}

function assertCanonicalPagination(result) {
  assert.equal(result.body.success, true);
  assert.ok(Array.isArray(result.body.data));
  assert.equal(result.body.data.length, 1);
  assert.deepEqual(result.body.pagination, {
    page: 1,
    limit: 10,
    total: 1,
    totalPages: 1,
    hasPrev: false,
    hasNext: false,
  });
  assert.equal(result.body.data.items, undefined);
  assert.equal(result.body.data.meta, undefined);
  assert.equal(result.body.data.pagination, undefined);
}

test("RoomType create validates required fields and duplicate name", async () => {
  assert.equal((await invoke(adminRoomTypes.create, { body: {} })).status, 400);
  assert.equal((await invoke(adminRoomTypes.create, { body: { name: "A", basePrice: 1 } })).status, 400);
  prisma.roomType.findFirst = async () => complete;
  prisma.amenity.count = async () => 0;
  const duplicate = await invoke(adminRoomTypes.create, {
    body: { name: "Deluxe", description: "Sea", basePrice: 100, amenities: [] },
  });
  assert.equal(duplicate.status, 409);
});

test("missing Amenity fails before atomic RoomType creation", async () => {
  prisma.roomType.findFirst = async () => null;
  prisma.amenity.count = async () => 0;
  let created = false;
  prisma.roomType.create = async () => { created = true; return { id: 1 }; };
  const result = await invoke(adminRoomTypes.create, {
    body: { name: "Deluxe", description: "Sea", basePrice: 100, amenities: [99] },
  });
  assert.equal(result.status, 404);
  assert.equal(created, false);
});

test("RoomType create persists Cloudinary metadata and first image primary", async () => {
  let findCalls = 0;
  prisma.roomType.findFirst = async () => (++findCalls < 3 ? null : complete);
  prisma.amenity.count = async () => 1;
  prisma.roomType.create = async () => ({ id: 1 });
  prisma.roomTypeAmenity.createMany = async () => ({ count: 1 });
  let imageData;
  prisma.roomTypeImage.createMany = async ({ data }) => { imageData = data; return { count: data.length }; };
  const result = await invoke(adminRoomTypes.create, {
    body: { name: "Deluxe", description: "Sea", basePrice: 100, amenities: [1] },
    files: [{ buffer: Buffer.from("jpeg"), mimetype: "image/jpeg", originalname: "a.jpg" }],
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.amenities[0].label, "Wi-Fi");
  assert.equal(result.body.data.images[0].isPrimary, true);
  assert.equal(imageData[0].url.includes("res.cloudinary.com"), true);
  assert.equal(imageData[0].publicId, "room-types/image-1");
  assert.equal(imageData[0].isPrimary, true);
});

test("PATCH update replaces amenities and returns complete RoomType", async () => {
  let findCalls = 0;
  prisma.roomType.findFirst = async () => (++findCalls === 1 ? complete : complete);
  prisma.amenity.count = async () => 1;
  prisma.roomType.update = async () => complete;
  prisma.roomTypeAmenity.deleteMany = async () => ({ count: 1 });
  prisma.roomTypeAmenity.createMany = async () => ({ count: 1 });
  const result = await invoke(adminRoomTypes.update, {
    params: { id: "1" }, body: { amenities: [1], description: "Updated" },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.roomTypeImages[0].thumbnail, true);
});

test("safe delete rejects referenced RoomType and repeated inactive deletion", async () => {
  prisma.roomType.findFirst = async () => complete;
  prisma.room.count = async () => 1;
  assert.equal((await invoke(adminRoomTypes.remove, { params: { id: "1" } })).status, 409);
  prisma.roomType.findFirst = async () => null;
  assert.equal((await invoke(adminRoomTypes.remove, { params: { id: "1" } })).status, 404);
});

test("public/staff detail and lists retain complete fields with canonical pagination", async () => {
  prisma.roomType.findFirst = async () => complete;
  prisma.promotion.findFirst = async () => null;
  prisma.promotion.findMany = async () => [];
  const detail = await invoke(publicRoomTypes.getById, { params: { id: "1" } });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.discountAmount, 0);
  assert.equal(detail.body.data.roomTypeImages[0].url, complete.images[0].url);

  prisma.roomType.findMany = async () => [complete];
  prisma.roomType.count = async () => 1;
  const publicList = await invoke(publicRoomTypes.list, { query: {} });
  assert.equal(publicList.status, 200);
  assertCanonicalPagination(publicList);

  const staffList = await invoke(adminRoomTypes.list, { query: {} });
  assert.equal(staffList.status, 200);
  assertCanonicalPagination(staffList);
});

test("safe availability blocks occupied bookings and requires active VACANT_CLEAN Room", async () => {
  prisma.roomType.findFirst = async () => complete;
  let receivedWhere;
  prisma.room.findFirst = async ({ where }) => { receivedWhere = where; return { id: 5 }; };
  const result = await invoke(publicRoomTypes.getRoomAvailable, {
    params: { id: "1" }, query: { checkIn: "2026-09-01", checkOut: "2026-09-02" },
  });
  assert.equal(result.status, 200);
  assert.equal(receivedWhere.isActive, true);
  assert.equal(receivedWhere.status, "VACANT_CLEAN");
  assert.deepEqual(receivedWhere.bookings.none.status.in, ["CONFIRMED", "OVERDUE", "CHECKED_IN"]);
});

test("DB failure after upload compensates the new Cloudinary asset", async () => {
  prisma.roomType.findFirst = async () => null;
  prisma.amenity.count = async () => 0;
  prisma.$transaction = async () => { throw new Error("DB_FAILED"); };
  const result = await invoke(adminRoomTypes.create, {
    body: { name: "Cloud", description: "Image", basePrice: 100 },
    files: [{ buffer: Buffer.from("jpeg"), mimetype: "image/jpeg", originalname: "a.jpg" }],
  });
  assert.equal(result.status, 500);
  assert.deepEqual(cloudinaryDeletes, ["room-types/image-1"]);
});

test("RoomType update retains selected images and cleans up removed Cloudinary images", async () => {
  const existing = {
    ...complete,
    images: [
      { id: 10, url: "https://res.cloudinary.com/test-cloud/image/upload/old.jpg", publicId: "room-types/old", alt: "old", isPrimary: true },
      { id: 11, url: "/uploads/room-types/legacy.jpg", publicId: null, alt: "legacy", isPrimary: false },
    ],
  };
  let findCalls = 0;
  prisma.roomType.findFirst = async () => (++findCalls === 1 ? existing : complete);
  prisma.roomType.update = async () => complete;
  prisma.roomTypeImage.deleteMany = async () => ({ count: 1 });
  prisma.roomTypeImage.createMany = async () => ({ count: 1 });
  prisma.roomTypeImage.findMany = async () => [{ id: 11 }, { id: 12 }];
  prisma.roomTypeImage.updateMany = async () => ({ count: 2 });
  prisma.roomTypeImage.update = async () => ({});
  const result = await invoke(adminRoomTypes.update, {
    params: { id: "1" },
    body: { imageIds: [11] },
    files: [{ buffer: Buffer.from("png"), mimetype: "image/png", originalname: "new.png" }],
  });
  assert.equal(result.status, 200);
  assert.deepEqual(cloudinaryDeletes, ["room-types/old"]);
});

test("RoomType update DB failure compensates only newly uploaded images", async () => {
  prisma.roomType.findFirst = async () => complete;
  prisma.$transaction = async () => { throw new Error("DB_FAILED"); };
  const result = await invoke(adminRoomTypes.update, {
    params: { id: "1" }, body: {},
    files: [{ buffer: Buffer.from("webp"), mimetype: "image/webp", originalname: "new.webp" }],
  });
  assert.equal(result.status, 500);
  assert.deepEqual(cloudinaryDeletes, ["room-types/image-1"]);
});

test("Cloudinary delete failure does not fail committed update or touch legacy files", async () => {
  const existing = {
    ...complete,
    images: [
      { id: 10, url: "https://res.cloudinary.com/test-cloud/image/upload/old.jpg", publicId: "room-types/old", isPrimary: true },
      { id: 11, url: "/uploads/room-types/legacy.jpg", publicId: null, isPrimary: false },
    ],
  };
  let findCalls = 0;
  prisma.roomType.findFirst = async () => (++findCalls === 1 ? existing : complete);
  prisma.roomType.update = async () => complete;
  prisma.roomTypeImage.deleteMany = async () => ({ count: 2 });
  prisma.roomTypeImage.findMany = async () => [];
  const attempted = [];
  setCloudinaryClientForTests({
    config() {},
    uploader: { async destroy(publicId) { attempted.push(publicId); throw new Error("provider unavailable"); } },
  });
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const result = await invoke(adminRoomTypes.update, {
      params: { id: "1" }, body: { imageIds: [] },
    });
    assert.equal(result.status, 200);
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(attempted, ["room-types/old"]);
});

test("RoomType admin and staff routes have separate responsibilities", () => {
  const find = (method, path) => roomTypeAdminRoute.stack.find(
    (layer) => layer.route?.path === path && layer.route.methods[method],
  );
  assert.ok(find("patch", "/:id"));
  assert.equal(find("put", "/:id"), undefined);
  assert.equal(find("patch", "/:id/active"), undefined);
  assert.equal(roomTypeRoute.stack.some((l) => l.route?.path === "/:id/avaibility"), false);
  assert.ok(roomTypeRoute.stack.some((l) => l.route?.path === "/:id/availability"));
  assert.equal(roomTypeStaffRoute.stack.filter((l) => l.route).length, 2);
  assert.equal(roomTypeStaffRoute.stack.every((l) => !l.route || l.route.methods.get), true);
});

test("Swagger documents Room and RoomType endpoints", () => {
  for (const path of [
    "/api/rooms", "/api/rooms/{id}", "/api/staff/rooms",
    "/api/staff/rooms/{id}", "/api/staff/rooms/{id}/status",
    "/api/room-types", "/api/room-types/{id}",
    "/api/staff/room-types", "/api/staff/room-types/{id}",
    "/api/admin/rooms/{id}/status", "/api/room-types/{id}/availability",
  ]) assert.ok(swaggerSpec.paths[path], `missing ${path}`);
  assert.notEqual(swaggerSpec.paths["/api/admin/rooms"].get.deprecated, true);
  assert.notEqual(swaggerSpec.paths["/api/admin/room-types/{id}"].patch.deprecated, true);
  assert.equal(swaggerSpec.paths["/api/staff/room-types/{id}"].put, undefined);
  assert.equal(swaggerSpec.paths["/api/room-types/{id}/avaibility"], undefined);
  assert.equal(swaggerSpec.paths["/api/admin/rooms/{id}/active"], undefined);
  assert.ok(swaggerSpec.paths["/api/admin/room-types"].post.requestBody.content["multipart/form-data"]);
  assert.ok(swaggerSpec.paths["/api/admin/room-types/{id}"].patch.requestBody.content["multipart/form-data"]);
  assert.equal(swaggerSpec.components.schemas.RoomTypeImageResponse.properties.publicId.nullable, true);
  for (const path of [
    "/api/rooms",
    "/api/staff/rooms",
    "/api/room-types",
    "/api/staff/room-types",
  ]) {
    const schema = swaggerSpec.paths[path].get.responses[200]
      .content["application/json"].schema;
    assert.equal(schema.properties.data.type, "array", `${path} data must be an array`);
    assert.equal(
      schema.properties.pagination.$ref,
      "#/components/schemas/Pagination",
      `${path} pagination must be top-level`,
    );
    assert.equal(schema.properties.data.properties, undefined);
  }
});
