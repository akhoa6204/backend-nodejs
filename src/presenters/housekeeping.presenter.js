export const HOUSEKEEPING_TASK_SELECT = Object.freeze({
  id: true,
  bookingId: true,
  roomId: true,
  type: true,
  status: true,
  note: true,
  staffId: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
  updatedAt: true,
  room: { select: { id: true, name: true } },
  staff: {
    select: {
      id: true,
      position: true,
      user: { select: { fullName: true } },
    },
  },
});

export function presentHousekeepingTask(task) {
  if (!task) return null;
  return {
    id: task.id,
    bookingId: task.bookingId ?? null,
    roomId: task.roomId,
    type: task.type,
    status: task.status === "DONE" ? "COMPLETED" : task.status,
    note: task.note ?? null,
    staffId: task.staffId ?? null,
    createdAt: task.createdAt,
    startedAt: task.startedAt ?? null,
    completedAt: task.completedAt ?? null,
    updatedAt: task.updatedAt,
    room: task.room ? { id: task.room.id, name: task.room.name } : null,
    staff: task.staff
      ? { id: task.staff.id, fullName: task.staff.user?.fullName ?? null, position: task.staff.position }
      : null,
  };
}
