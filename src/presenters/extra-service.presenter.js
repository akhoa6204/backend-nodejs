export function presentExtraService(service) {
  return {
    id: service.id,
    name: service.name,
    description: service.description ?? null,
    basePrice: Number(service.price),
    type: service.type,
  };
}
