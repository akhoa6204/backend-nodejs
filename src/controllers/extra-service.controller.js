import { prisma } from "../config/prisma.js";
import { buildOffsetMeta } from "../utils/pagination.js";
import { bad, success } from "../utils/response.js";
import baseLogger from "../utils/logger.js";
import { presentExtraService } from "../presenters/extra-service.presenter.js";
import { mapExtraServiceReadError, parseExtraServiceId, parseExtraServiceListQuery } from "../validators/extra-service.validator.js";
import {
  createExtraService,
  deleteExtraService,
  findActiveExtraService,
  listExtraServices,
  updateExtraService,
} from "../services/extra-service.service.js";

const logger = baseLogger.child({
  module: "ServiceController",
});

export async function list(req, res) {
  try {
    const { page, limit, skip, q, type } = parseExtraServiceListQuery(req.query);
    const [items, total] = await listExtraServices(prisma, {
      page,
      limit,
      skip,
      q,
      type,
    });

    return success(
      res,
      items.map(presentExtraService),
      "OK",
      200,
      buildOffsetMeta({ total, page, limit }),
    );
  } catch (error) {
    const mapped = mapExtraServiceReadError(error);
    if (mapped.status < 500) return bad(res, mapped.message, mapped.status);
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        type: req.query?.type,
        page: req.query?.page,
        limit: req.query?.limit,
      },
      "List services failed",
    );

    return bad(res, mapped.message, mapped.status);
  }
}

export async function create(req, res) {
  try {
    const service = await createExtraService(prisma, req.body);
    return success(res, presentExtraService(service), "OK", 201);
  } catch (error) {
    const mapped = mapExtraServiceReadError(error);
    if (mapped.status < 500) return bad(res, mapped.message, mapped.status);
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        type: req.body?.type,
      },
      "Create service failed",
    );

    return bad(res, mapped.message, mapped.status);
  }
}

export async function update(req, res) {
  try {
    const service = await updateExtraService(prisma, req.params.id, req.body);
    return success(res, presentExtraService(service), "OK", 200);
  } catch (error) {
    const mapped = mapExtraServiceReadError(error);
    if (mapped.status < 500) return bad(res, mapped.message, mapped.status);
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        serviceId: req.params?.id,
        type: req.body?.type,
      },
      "Update service failed",
    );

    return bad(res, mapped.message, mapped.status);
  }
}

export async function remove(req, res) {
  try {
    await deleteExtraService(prisma, req.params.id);
    return success(res, null, "Delete Service Successfully", 200);
  } catch (error) {
    const mapped = mapExtraServiceReadError(error);
    if (mapped.status < 500) return bad(res, mapped.message, mapped.status);
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        serviceId: req.params?.id,
      },
      "Delete service failed",
    );

    return bad(res, mapped.message, mapped.status);
  }
}

export async function getById(req, res) {
  try {
    const id = parseExtraServiceId(req.params.id);

    const service = await findActiveExtraService(prisma, id);

    if (!service) return bad(res, "Không tồn tại dịch vụ", 404);
    return success(res, presentExtraService(service), "OK", 200);
  } catch (error) {
    const mapped = mapExtraServiceReadError(error);
    if (mapped.status < 500) return bad(res, mapped.message, mapped.status);
    logger.error(
      {
        err: error,
        userId: req.user?.id,
        serviceId: req.params?.id,
      },
      "Get service failed",
    );

    return bad(res, mapped.message, mapped.status);
  }
}
