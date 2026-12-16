import {
  buildExtraServiceWhere,
  ExtraServiceReadError,
  parseExtraServiceId,
  validateExtraServiceCreate,
  validateExtraServiceUpdate,
} from "../validators/extra-service.validator.js";

export async function listExtraServices(client, { skip, limit, q, type }) {
  const where = buildExtraServiceWhere({ q, type });
  return Promise.all([
    client.service.findMany({
      where,
      skip,
      take: limit,
      orderBy: { id: "desc" },
    }),
    client.service.count({ where }),
  ]);
}

export function findActiveExtraService(client, id) {
  return client.service.findFirst({
    where: { id, isActive: true },
    select: {
      id: true,
      name: true,
      price: true,
      type: true,
      description: true,
    },
  });
}

async function rejectActiveNameConflict(client, name, excludedId) {
  const duplicate = await client.service.findFirst({
    where: {
      name,
      isActive: true,
      ...(excludedId ? { id: { not: excludedId } } : {}),
    },
    select: { id: true },
  });
  if (duplicate) {
    throw new ExtraServiceReadError(
      "SERVICE_ALREADY_EXISTS",
      "Service already exists",
    );
  }
}

export async function createExtraService(client, body) {
  const input = validateExtraServiceCreate(body);
  await rejectActiveNameConflict(client, input.name);
  return client.service.create({ data: { ...input, isActive: true } });
}

export async function updateExtraService(client, idValue, body) {
  const id = parseExtraServiceId(idValue);
  const input = validateExtraServiceUpdate(body);
  return client.$transaction(async (tx) => {
    const rows = await tx.$queryRaw`SELECT id FROM Service WHERE id = ${id} FOR UPDATE`;
    if (!rows.length) {
      throw new ExtraServiceReadError("SERVICE_NOT_FOUND", "Service not found");
    }
    const current = await tx.service.findUnique({
      where: { id },
      select: { id: true, name: true, isActive: true },
    });
    if (!current?.isActive) {
      throw new ExtraServiceReadError("SERVICE_NOT_FOUND", "Service not found");
    }
    if (input.name !== undefined && input.name !== current.name) {
      await rejectActiveNameConflict(tx, input.name, id);
    }
    return tx.service.update({ where: { id }, data: input });
  }, { isolationLevel: "ReadCommitted" });
}

export async function deleteExtraService(client, idValue) {
  const id = parseExtraServiceId(idValue);
  return client.$transaction(async (tx) => {
    const rows = await tx.$queryRaw`SELECT id FROM Service WHERE id = ${id} FOR UPDATE`;
    if (!rows.length) {
      throw new ExtraServiceReadError("SERVICE_NOT_FOUND", "Service not found");
    }
    const current = await tx.service.findUnique({
      where: { id },
      select: { id: true, isActive: true },
    });
    if (!current?.isActive) {
      throw new ExtraServiceReadError("SERVICE_NOT_FOUND", "Service not found");
    }
    await tx.service.update({ where: { id }, data: { isActive: false } });
  }, { isolationLevel: "ReadCommitted" });
}
