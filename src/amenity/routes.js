import { Router } from "express";
import { auth, requirePermission } from "../middleware/auth.js";
import { list } from "./controller.js";

export const amenitiesRouter = Router();
amenitiesRouter.get("/", auth(true), requirePermission("AMENITY_READ"), list);
