export const COLLECTION_PAYMENT_TYPES = Object.freeze([
  "DEPOSIT",
  "ROOM_PAYMENT",
  "SERVICE_PAYMENT",
]);

export function isCollectionPaymentType(type) {
  return COLLECTION_PAYMENT_TYPES.includes(type);
}

export const PAYMENT_STATUSES = Object.freeze(["PENDING", "SUCCESS", "FAILED"]);

export const PAYMENT_TYPES = Object.freeze([
  "DEPOSIT",
  "ROOM_PAYMENT",
  "SERVICE_PAYMENT",
  "REFUND",
]);
