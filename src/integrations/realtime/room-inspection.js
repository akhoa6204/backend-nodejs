import { bookingRoom, getIO } from "../../lib/socket.js";

export function publishRoomInspected(
  { bookingId, inspectionTaskId },
  socketServer = getIO(),
) {
  socketServer.to(bookingRoom(bookingId)).emit("room_inspected", {
    bookingId,
    inspectionTaskId,
    inspected: true,
  });
}
