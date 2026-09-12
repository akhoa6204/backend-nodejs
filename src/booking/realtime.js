export async function canSubscribeToBooking(db, user, bookingId) {
  if (user.role === "USER") {
    const booking = await db.booking.findUnique({
      where: { id: bookingId },
      select: { customer: { select: { userId: true } } },
    });
    return booking?.customer?.userId === user.id;
  }

  return user.permissions.includes("BOOKING_READ");
}
