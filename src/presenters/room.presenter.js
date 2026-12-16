import { presentRoomType, roomTypeInclude } from "./room-type.presenter.js";

export const roomInclude = {
  roomType: { include: roomTypeInclude },
};

export function presentRoom(room) {
  return {
    ...room,
    roomType: room.roomType ? presentRoomType(room.roomType) : null,
  };
}
