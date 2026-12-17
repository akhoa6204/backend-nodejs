const ACTIONS = ["CREATE", "READ", "UPDATE", "DELETE"];
const RESOURCES = [
  "AMENITY",
  "BOOKING",
  "EXTRA_SERVICE",
  "HOUSEKEEPING_TASK",
  "INVALIDATED_TOKEN",
  "INVOICE",
  "INVOICE_ITEM",
  "INVOICE_PROMOTION",
  "PAYMENT",
  "PERMISSION",
  "PROMOTION",
  "ROLE",
  "ROOM",
  "ROOM_TYPE",
  "ROOM_TYPE_IMAGE",
  "SHIFT",
  "STAFF_SHIFT_ASSIGNMENT",
  "USER",
  "REVIEW",
  "SETTING",
  "MAINTENANCE",
  "GUEST",
  "PRICING",
  "AUDIT_LOG",
  "GUEST_REQUEST",
];
const FOCUSED_PERMISSIONS = ["REFUND_CREATE", "REFUND_UPDATE"];

export const ALL_PERMISSIONS = Object.freeze(
  [
    ...RESOURCES.flatMap((resource) =>
      ACTIONS.map((action) => `${resource}_${action}`),
    ),
    ...FOCUSED_PERMISSIONS,
  ],
);

const receptionPermissions = [
  "BOOKING_CREATE", "BOOKING_READ", "BOOKING_UPDATE",
  "HOUSEKEEPING_TASK_CREATE", "HOUSEKEEPING_TASK_READ", "HOUSEKEEPING_TASK_UPDATE",
  "INVOICE_CREATE", "INVOICE_READ", "INVOICE_UPDATE",
  "INVOICE_ITEM_CREATE", "INVOICE_ITEM_READ", "INVOICE_ITEM_UPDATE", "INVOICE_ITEM_DELETE",
  "INVOICE_PROMOTION_CREATE", "INVOICE_PROMOTION_READ", "INVOICE_PROMOTION_UPDATE", "INVOICE_PROMOTION_DELETE",
  "PAYMENT_CREATE", "PAYMENT_READ", "PAYMENT_UPDATE",
  "ROOM_READ", "ROOM_UPDATE",
  "ROOM_TYPE_READ", "ROOM_TYPE_UPDATE",
  "PROMOTION_READ",
  "SHIFT_READ",
  "ROOM_TYPE_IMAGE_READ",
  "USER_READ",
  "EXTRA_SERVICE_READ",
  "AMENITY_READ",
  "STAFF_SHIFT_ASSIGNMENT_READ",
  "SETTING_READ",
  "MAINTENANCE_CREATE", "MAINTENANCE_READ", "MAINTENANCE_UPDATE",
  "GUEST_CREATE", "GUEST_READ", "GUEST_UPDATE",
  "PRICING_READ",
  "GUEST_REQUEST_CREATE", "GUEST_REQUEST_READ", "GUEST_REQUEST_UPDATE",
];

const housekeepingPermissions = [
  "HOUSEKEEPING_TASK_CREATE",
  "HOUSEKEEPING_TASK_READ",
  "HOUSEKEEPING_TASK_UPDATE",
  "SHIFT_READ",
  "USER_READ",
  "STAFF_SHIFT_ASSIGNMENT_READ",
  "MAINTENANCE_CREATE", "MAINTENANCE_READ",
  "GUEST_REQUEST_READ", "GUEST_REQUEST_UPDATE",
];

const userPermissions = [
  "BOOKING_CREATE", "BOOKING_READ", "BOOKING_UPDATE",
  "PAYMENT_CREATE",
  "ROOM_READ", "ROOM_TYPE_READ", "PROMOTION_READ", "ROOM_TYPE_IMAGE_READ",
  "USER_READ", "AMENITY_READ", "INVOICE_READ",
  "REVIEW_READ", "REVIEW_CREATE",
];

export const ROLE_PERMISSIONS = Object.freeze({
  ADMIN: ALL_PERMISSIONS,
  MANAGER: ALL_PERMISSIONS,
  RECEPTIONIST: Object.freeze(receptionPermissions),
  HOUSEKEEPING: Object.freeze(housekeepingPermissions),
  USER: Object.freeze(userPermissions),
});

export function normalizeRole(role) {
  if (!role || typeof role !== "string") return null;
  const normalized = role.toUpperCase().replace(/^ROLE_/, "");
  if (normalized === "CUSTOMER") return "USER";
  if (normalized === "RECEPTION") return "RECEPTIONIST";
  return Object.hasOwn(ROLE_PERMISSIONS, normalized) ? normalized : null;
}

export function permissionsForRole(role) {
  const canonicalRole = normalizeRole(role);
  return canonicalRole ? [...ROLE_PERMISSIONS[canonicalRole]] : [];
}

export function scopeForRole(role) {
  const canonicalRole = normalizeRole(role);
  if (!canonicalRole) return "";
  return [`ROLE_${canonicalRole}`, ...ROLE_PERMISSIONS[canonicalRole]].join(" ");
}

/**
 * Plain-language capabilities shown on the "Tài khoản & phân quyền" screen.
 * full: permission (or roles) that grants the capability; read: permission
 * that gives view-only access.
 */
export const CAPABILITIES = Object.freeze([
  { key: "FRONT_OFFICE", full: "BOOKING_READ" },
  { key: "STAY_ACTIONS", full: "BOOKING_UPDATE" },
  { key: "COLLECT_PAYMENT", full: "PAYMENT_CREATE" },
  { key: "REFUND", full: "REFUND_CREATE" },
  { key: "GUESTS", full: "GUEST_UPDATE", read: "GUEST_READ" },
  { key: "HOUSEKEEPING", full: "HOUSEKEEPING_TASK_UPDATE" },
  { key: "MAINTENANCE", full: "MAINTENANCE_UPDATE", read: "MAINTENANCE_CREATE" },
  { key: "SERVICES", full: "EXTRA_SERVICE_UPDATE", read: "EXTRA_SERVICE_READ" },
  { key: "PRICING", full: "PRICING_UPDATE", read: "PRICING_READ" },
  { key: "PROMOTIONS", full: "PROMOTION_UPDATE", read: "PROMOTION_READ" },
  { key: "REPORTS", roles: ["ADMIN", "MANAGER"] },
  { key: "STAFF_AND_SETTINGS", full: "SETTING_UPDATE", read: "SETTING_READ" },
  { key: "AUDIT_LOG", full: "AUDIT_LOG_READ" },
  { key: "OWN_SHIFTS", full: "SHIFT_READ" },
]);

const STAFF_ROLES = ["MANAGER", "RECEPTIONIST", "HOUSEKEEPING"];

/** FULL, READ or NONE for each staff role and capability. */
export function capabilityMatrix() {
  return CAPABILITIES.map((capability) => ({
    key: capability.key,
    access: Object.fromEntries(STAFF_ROLES.map((role) => {
      const permissions = ROLE_PERMISSIONS[role];
      if (capability.roles) return [role, capability.roles.includes(role) ? "FULL" : "NONE"];
      if (permissions.includes(capability.full)) return [role, "FULL"];
      if (capability.read && permissions.includes(capability.read)) return [role, "READ"];
      return [role, "NONE"];
    })),
  }));
}
