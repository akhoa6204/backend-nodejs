import {
  cleanupCloudinaryImages,
  uploadRoomTypeImages,
} from "../integrations/cloudinary/client.js";

export class RoomTypeImageUploadError extends Error {
  constructor(cause) {
    super("ROOM_TYPE_IMAGE_UPLOAD_FAILED", { cause });
    this.name = "RoomTypeImageUploadError";
  }
}

export async function executeRoomTypeImageWrite({
  files = [],
  write,
  onCompensationFailure,
}) {
  let uploadedImages;
  try {
    uploadedImages = await uploadRoomTypeImages(files);
  } catch (error) {
    throw new RoomTypeImageUploadError(error);
  }

  try {
    return await write(uploadedImages);
  } catch (error) {
    try {
      await cleanupCloudinaryImages(uploadedImages.map((image) => image.publicId));
    } catch (cleanupError) {
      onCompensationFailure?.(cleanupError, uploadedImages.length);
    }
    throw error;
  }
}

export async function cleanupReplacedRoomTypeImages(publicIds, onCleanupFailure) {
  try {
    await cleanupCloudinaryImages(publicIds);
  } catch (error) {
    onCleanupFailure?.(error, publicIds.filter(Boolean).length);
  }
}
