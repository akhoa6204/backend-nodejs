import { v2 as cloudinary } from "cloudinary";

const ROOM_TYPE_FOLDER = "room-types";

let client = cloudinary;

function configure() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error("CLOUDINARY_CONFIGURATION_INVALID");
  }
  client.config({ cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret, secure: true });
}

export function roomTypeCloudinaryFolder() {
  return ROOM_TYPE_FOLDER;
}

export async function uploadRoomTypeImage(file) {
  configure();
  return new Promise((resolve, reject) => {
    const stream = client.uploader.upload_stream(
      { folder: roomTypeCloudinaryFolder(), resource_type: "image" },
      (error, result) => {
        if (error || !result?.secure_url || !result?.public_id)
          return reject(error || new Error("CLOUDINARY_UPLOAD_INVALID_RESPONSE"));
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          alt: file.originalname || null,
        });
      },
    );
    stream.end(file.buffer);
  });
}

/** Upload an issue photo for a maintenance ticket. */
export async function uploadMaintenancePhoto(file) {
  configure();
  return new Promise((resolve, reject) => {
    const stream = client.uploader.upload_stream(
      { folder: "maintenance", resource_type: "image" },
      (error, result) => {
        if (error || !result?.secure_url || !result?.public_id)
          return reject(error || new Error("CLOUDINARY_UPLOAD_INVALID_RESPONSE"));
        resolve({ url: result.secure_url, publicId: result.public_id });
      },
    );
    stream.end(file.buffer);
  });
}

/** Upload a damage photo for a check-out inspection line. */
export async function uploadInspectionPhoto(file) {
  configure();
  return new Promise((resolve, reject) => {
    const stream = client.uploader.upload_stream(
      { folder: "inspection", resource_type: "image" },
      (error, result) => {
        if (error || !result?.secure_url || !result?.public_id)
          return reject(error || new Error("CLOUDINARY_UPLOAD_INVALID_RESPONSE"));
        resolve({ url: result.secure_url, publicId: result.public_id });
      },
    );
    stream.end(file.buffer);
  });
}

export async function deleteCloudinaryImage(publicId) {
  if (!publicId) return false;
  configure();
  await client.uploader.destroy(publicId, { resource_type: "image" });
  return true;
}

export async function cleanupCloudinaryImages(publicIds, { log = console } = {}) {
  const uniqueIds = [...new Set((publicIds || []).filter(Boolean))];
  const results = await Promise.allSettled(uniqueIds.map(deleteCloudinaryImage));
  results.forEach((result, index) => {
    if (result.status === "rejected")
      log.warn?.(`Cloudinary cleanup failed for publicId=${uniqueIds[index]}`);
  });
  return results;
}

export async function uploadRoomTypeImages(files = []) {
  const uploaded = [];
  try {
    for (const file of files) uploaded.push(await uploadRoomTypeImage(file));
    return uploaded;
  } catch (error) {
    await cleanupCloudinaryImages(uploaded.map((image) => image.publicId));
    throw error;
  }
}

export function setCloudinaryClientForTests(nextClient) {
  client = nextClient || cloudinary;
}
