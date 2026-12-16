import { Router } from "express";
import { auth, requirePermission } from "../middlewares/auth.middleware.js";
import { list } from "../controllers/amenity.controller.js";

export const amenitiesRouter = Router();
amenitiesRouter.get("/", auth(true), requirePermission("AMENITY_READ"), list);
