import multer from "multer";
import path from "path";
import { bad } from "../utils/response.js";
import baseLogger from "../utils/logger.js";

const logger = baseLogger.child({
  module: "UploadMiddleware",
});

export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;

export const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

export const isAllowedImage = (file) => {
  const extension = path.extname(file.originalname || "").toLowerCase();

  return (
    ALLOWED_IMAGE_TYPES.has(file.mimetype) &&
    ALLOWED_IMAGE_EXTENSIONS.has(extension) &&
    (file.size === undefined ||
      (file.size > 0 && file.size <= MAX_IMAGE_SIZE_BYTES))
  );
};

const IMAGE_FILTER = (_, file, cb) => {
  if (isAllowedImage(file)) {
    return cb(null, true);
  }

  return cb(new Error("Only JPG, PNG, or WebP images are allowed"), false);
};

export const uploadRoomTypeImages = multer({
  storage: multer.memoryStorage(),
  fileFilter: IMAGE_FILTER,
  limits: {
    fileSize: MAX_IMAGE_SIZE_BYTES,
  },
}).array("images", 10);

export const uploadMaintenancePhotos = multer({
  storage: multer.memoryStorage(),
  fileFilter: IMAGE_FILTER,
  limits: {
    fileSize: MAX_IMAGE_SIZE_BYTES,
  },
}).array("photos", 5);

export const uploadInspectionPhotos = multer({
  storage: multer.memoryStorage(),
  fileFilter: IMAGE_FILTER,
  limits: {
    fileSize: MAX_IMAGE_SIZE_BYTES,
  },
}).array("photos", 3);

export const handleUploadError = (err, req, res, next) => {
  if (!err) {
    return next();
  }

  if (err.code === "LIMIT_FILE_SIZE") {
    return bad(
      res,
      "Only JPG, PNG, or WebP images up to 5 MB are allowed",
      400,
    );
  }

  if (err.code === "LIMIT_FILE_COUNT") {
    return bad(res, "Too many files", 400);
  }

  if (err instanceof multer.MulterError) {
    return bad(res, err.message || "Upload error", 400);
  }

  if (err.message === "Only JPG, PNG, or WebP images are allowed") {
    return bad(res, err.message, 400);
  }

  logger.error(
    {
      err,
      userId: req.user?.id,
      path: req.originalUrl,
      method: req.method,
    },
    "Unexpected upload error",
  );

  return bad(res, "Upload failed", 500);
};
