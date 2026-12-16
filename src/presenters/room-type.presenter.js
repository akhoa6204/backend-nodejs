export const roomTypeInclude = {
  amenities: { include: { amenity: true } },
  images: { orderBy: [{ isPrimary: "desc" }, { id: "asc" }] },
};

export function presentRoomType(roomType, extras = {}) {
  const amenities = (roomType.amenities || []).map(
    (item) => item.amenity || item,
  );
  const images = (roomType.images || []).map((image) => ({
    id: image.id,
    url: image.url,
    publicId: image.publicId ?? null,
    alt: image.alt ?? null,
    isPrimary: image.isPrimary,
  }));
  return {
    ...roomType,
    basePrice: Number(roomType.basePrice ?? 0),
    amenities,
    images,
    roomTypeImages: images.map((image) => ({
      id: image.id,
      url: image.url,
      publicId: image.publicId,
      alt: image.alt,
      thumbnail: image.isPrimary,
      isPrimary: image.isPrimary,
    })),
    ...extras,
  };
}
