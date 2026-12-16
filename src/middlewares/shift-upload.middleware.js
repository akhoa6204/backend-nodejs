import multer from "multer";
import path from "node:path";
import { bad } from "../utils/response.js";

export const MAX_SHIFT_IMPORT_BYTES = 10 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SHIFT_IMPORT_BYTES, files: 1 },
  fileFilter: (_req, file, callback) => {
    const valid = path.extname(file.originalname || "").toLowerCase() === ".xlsx";
    callback(valid ? null : new Error("INVALID_SHIFT_IMPORT_FILE"), valid);
  },
}).single("file");

export function shiftImportUpload(req, res, next) {
  if (!req.is("multipart/form-data")) return next();
  return upload(req, res, (error) => {
    if (!error) return next();
    if (error instanceof multer.MulterError || error.message === "INVALID_SHIFT_IMPORT_FILE") {
      return bad(res, "Invalid shift import file", 400);
    }
    return next(error);
  });
}

