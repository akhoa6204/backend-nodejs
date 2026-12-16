export const maintenanceCode = (id) => `BT-${String(id).padStart(4, "0")}`;

export const maintenanceInclude = Object.freeze({
  room: { select: { id: true, name: true, status: true, roomType: { select: { id: true, name: true } } } },
});

export function presentMaintenanceTicket(ticket) {
  return {
    id: ticket.id,
    code: maintenanceCode(ticket.id),
    scope: ticket.roomId ? "ROOM" : "COMMON",
    room: ticket.room
      ? { id: ticket.room.id, name: ticket.room.name, status: ticket.room.status, roomType: ticket.room.roomType ?? null }
      : null,
    location: ticket.location,
    category: ticket.category,
    description: ticket.description,
    priority: ticket.priority,
    status: ticket.status,
    vendor: ticket.vendor,
    note: ticket.note,
    blocksRoom: ticket.blocksRoom,
    expectedDoneAt: ticket.expectedDoneAt?.toISOString() ?? null,
    resolvedAt: ticket.resolvedAt?.toISOString() ?? null,
    reportedById: ticket.reportedById,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
  };
}
