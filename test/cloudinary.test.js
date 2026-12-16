import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanupCloudinaryImages,
  setCloudinaryClientForTests,
  uploadRoomTypeImage,
  uploadRoomTypeImages,
} from "../src/integrations/cloudinary.js";
import {
  handleUploadError,
  isAllowedImage,
  MAX_IMAGE_SIZE_BYTES,
} from "../src/middlewares/room-type-upload.middleware.js";

const credentials = {
  CLOUDINARY_CLOUD_NAME: "test-cloud",
  CLOUDINARY_API_KEY: "test-key",
  CLOUDINARY_API_SECRET: "test-secret",
};

test.beforeEach(() => Object.assign(process.env, credentials));
test.afterEach(() => setCloudinaryClientForTests());

test("JPEG, PNG, and WebP metadata are accepted", () => {
  assert.equal(isAllowedImage({ originalname: "a.jpg", mimetype: "image/jpeg", size: 1 }), true);
  assert.equal(isAllowedImage({ originalname: "a.png", mimetype: "image/png", size: 1 }), true);
  assert.equal(isAllowedImage({ originalname: "a.webp", mimetype: "image/webp", size: 1 }), true);
});

test("invalid MIME and files over 5 MB are rejected", () => {
  assert.equal(isAllowedImage({ originalname: "a.gif", mimetype: "image/gif", size: 1 }), false);
  assert.equal(isAllowedImage({ originalname: "a.jpg", mimetype: "image/jpeg", size: MAX_IMAGE_SIZE_BYTES + 1 }), false);
});

test("Multer size errors produce a clean 400 response", () => {
  const state = {};
  const res = {
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; },
  };
  handleUploadError({ code: "LIMIT_FILE_SIZE" }, {}, res, () => {});
  assert.equal(state.status, 400);
  assert.equal(state.body.success, false);
  assert.equal(state.body.message.includes("5 MB"), true);
});

test("successful upload maps secure URL, publicId, and alt", async () => {
  let configured;
  setCloudinaryClientForTests({
    config(value) { configured = value; },
    uploader: {
      upload_stream(options, callback) {
        assert.equal(options.folder, "room-types");
        return { end: () => callback(null, { secure_url: "https://res.cloudinary.com/test-cloud/image/upload/a.jpg", public_id: "room-types/a" }) };
      },
    },
  });
  const image = await uploadRoomTypeImage({ buffer: Buffer.from("x"), originalname: "alt.jpg" });
  assert.equal(configured.cloud_name, "test-cloud");
  assert.deepEqual(image, { url: "https://res.cloudinary.com/test-cloud/image/upload/a.jpg", publicId: "room-types/a", alt: "alt.jpg" });
});

test("partial upload failure compensates assets uploaded by the request", async () => {
  let uploadCount = 0;
  const deleted = [];
  setCloudinaryClientForTests({
    config() {},
    uploader: {
      upload_stream(_options, callback) {
        return { end: () => {
          uploadCount += 1;
          if (uploadCount === 2) callback(new Error("provider failed"));
          else callback(null, { secure_url: "https://res.cloudinary.com/test-cloud/image/upload/a.jpg", public_id: "room-types/a" });
        } };
      },
      async destroy(publicId) { deleted.push(publicId); },
    },
  });
  await assert.rejects(() => uploadRoomTypeImages([
    { buffer: Buffer.from("1"), originalname: "1.jpg" },
    { buffer: Buffer.from("2"), originalname: "2.jpg" },
  ]));
  assert.deepEqual(deleted, ["room-types/a"]);
});

test("best-effort delete failure is reported to logs but does not throw", async () => {
  const warnings = [];
  setCloudinaryClientForTests({
    config() {},
    uploader: { async destroy() { throw new Error("temporary provider failure"); } },
  });
  const results = await cleanupCloudinaryImages([null, "room-types/a"], {
    log: { warn: (message) => warnings.push(message) },
  });
  assert.equal(results[0].status, "rejected");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].includes("room-types/a"), true);
});
