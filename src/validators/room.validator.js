export function parseAvailabilityDates(query = {}) {
  const startRaw = query.startDate ?? query.checkIn;
  const endRaw = query.endDate ?? query.checkOut;
  if (!startRaw && !endRaw) return { start: null, end: null };
  if (!startRaw || !endRaw) {
    return { error: "startDate and endDate are required together" };
  }
  const start = new Date(startRaw);
  const end = new Date(endRaw);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) {
    return { error: "Check-out date must be after check-in date" };
  }
  return { start, end };
}
