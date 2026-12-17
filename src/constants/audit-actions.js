/**
 * Changes written to the activity log. Each entry: [method, path, action,
 * category, entityType, idParam]. idParam names the path parameter holding the
 * changed record's id; null means the id comes from the response (new records)
 * or there is no single record.
 */
const RULES = [
  ["POST", "/api/bookings", "BOOKING_CREATED", "BOOKING", "BOOKING", null],
  ["PATCH", "/api/bookings/:id/cancel", "BOOKING_CANCELLED", "BOOKING", "BOOKING", "id"],
  ["POST", "/api/staff/bookings", "BOOKING_CREATED", "BOOKING", "BOOKING", null],
  ["PATCH", "/api/staff/bookings/:id/confirm", "BOOKING_CONFIRMED", "BOOKING", "BOOKING", "id"],
  ["PATCH", "/api/staff/bookings/:id/check-in", "BOOKING_CHECKED_IN", "BOOKING", "BOOKING", "id"],
  ["PATCH", "/api/staff/bookings/:id/check-out", "BOOKING_CHECKED_OUT", "BOOKING", "BOOKING", "id"],
  ["PATCH", "/api/staff/bookings/:id/extend", "BOOKING_EXTENDED", "BOOKING", "BOOKING", "id"],
  ["PATCH", "/api/staff/bookings/:id/cancel", "BOOKING_CANCELLED", "BOOKING", "BOOKING", "id"],
  ["PATCH", "/api/staff/bookings/:id/no-show", "BOOKING_NO_SHOW", "BOOKING", "BOOKING", "id"],
  ["PATCH", "/api/staff/bookings/:id", "BOOKING_UPDATED", "BOOKING", "BOOKING", "id"],

  ["POST", "/api/admin/payments", "PAYMENT_RECORDED", "PAYMENT", "PAYMENT", null],
  ["PATCH", "/api/admin/payments/:id", "PAYMENT_UPDATED", "PAYMENT", "PAYMENT", "id"],
  ["POST", "/api/staff/payments/:paymentId/refunds", "REFUND_CREATED", "PAYMENT", "PAYMENT", "paymentId"],
  ["PATCH", "/api/staff/refunds/:refundId/status", "REFUND_UPDATED", "PAYMENT", "REFUND", "refundId"],
  ["POST", "/api/staff/invoices/:invoiceId/invoice-items", "INVOICE_ITEM_ADDED", "PAYMENT", "INVOICE", "invoiceId"],
  ["PATCH", "/api/staff/invoices/invoice-items/:itemId", "INVOICE_ITEM_UPDATED", "PAYMENT", "INVOICE_ITEM", "itemId"],
  ["DELETE", "/api/staff/invoices/invoice-items/:itemId", "INVOICE_ITEM_REMOVED", "PAYMENT", "INVOICE_ITEM", "itemId"],
  ["POST", "/api/staff/cashier/shift-close", "CASH_SHIFT_CLOSED", "PAYMENT", "CASH_SHIFT", null],
  ["POST", "/api/staff/cashier/e-invoices", "E_INVOICE_ISSUED", "PAYMENT", "INVOICE", null],
  ["POST", "/api/staff/invoices/:invoiceId/email", "INVOICE_EMAILED", "PAYMENT", "INVOICE", "invoiceId"],
  ["POST", "/api/staff/guest-requests", "GUEST_REQUEST_CREATED", "BOOKING", "GUEST_REQUEST", null],
  ["PATCH", "/api/staff/guest-requests/:id", "GUEST_REQUEST_UPDATED", "BOOKING", "GUEST_REQUEST", "id"],

  ["PUT", "/api/staff/pricing/rates", "RATES_CHANGED", "PRICING", "ROOM_RATE", null],
  ["POST", "/api/staff/pricing/rates/bulk", "RATES_BULK_CHANGED", "PRICING", "ROOM_RATE", null],
  ["POST", "/api/staff/pricing/rules", "PRICING_RULE_CREATED", "PRICING", "PRICING_RULE", null],
  ["PATCH", "/api/staff/pricing/rules/:id", "PRICING_RULE_UPDATED", "PRICING", "PRICING_RULE", "id"],
  ["DELETE", "/api/staff/pricing/rules/:id", "PRICING_RULE_DELETED", "PRICING", "PRICING_RULE", "id"],
  ["POST", "/api/admin/promotions", "PROMOTION_CREATED", "PRICING", "PROMOTION", null],
  ["PATCH", "/api/admin/promotions/:id", "PROMOTION_UPDATED", "PRICING", "PROMOTION", "id"],
  ["DELETE", "/api/admin/promotions/:id", "PROMOTION_DELETED", "PRICING", "PROMOTION", "id"],

  ["PATCH", "/api/staff/rooms/:id/status", "ROOM_STATUS_CHANGED", "ROOM", "ROOM", "id"],
  ["PATCH", "/api/admin/rooms/:id/status", "ROOM_STATUS_CHANGED", "ROOM", "ROOM", "id"],
  ["POST", "/api/admin/rooms", "ROOM_CREATED", "ROOM", "ROOM", null],
  ["PATCH", "/api/admin/rooms/:id", "ROOM_UPDATED", "ROOM", "ROOM", "id"],
  ["DELETE", "/api/admin/rooms/:id", "ROOM_DELETED", "ROOM", "ROOM", "id"],
  ["POST", "/api/admin/room-types", "ROOM_TYPE_CREATED", "ROOM", "ROOM_TYPE", null],
  ["PATCH", "/api/admin/room-types/:id", "ROOM_TYPE_UPDATED", "ROOM", "ROOM_TYPE", "id"],
  ["DELETE", "/api/admin/room-types/:id", "ROOM_TYPE_DELETED", "ROOM", "ROOM_TYPE", "id"],
  ["POST", "/api/staff/housekeepings", "HOUSEKEEPING_CREATED", "ROOM", "HOUSEKEEPING", null],
  ["PATCH", "/api/staff/housekeepings/:id", "HOUSEKEEPING_UPDATED", "ROOM", "HOUSEKEEPING", "id"],
  ["POST", "/api/staff/maintenance", "MAINTENANCE_REPORTED", "ROOM", "MAINTENANCE", null],
  ["PATCH", "/api/staff/maintenance/:id", "MAINTENANCE_UPDATED", "ROOM", "MAINTENANCE", "id"],
  ["POST", "/api/staff/maintenance/:id/reopen-room", "MAINTENANCE_ROOM_REOPENED", "ROOM", "MAINTENANCE", "id"],
  ["POST", "/api/staff/maintenance/:id/photos", "MAINTENANCE_PHOTOS_ADDED", "ROOM", "MAINTENANCE", "id"],
  ["DELETE", "/api/staff/maintenance/:id/photos/:photoId", "MAINTENANCE_PHOTO_REMOVED", "ROOM", "MAINTENANCE", "id"],
  ["POST", "/api/staff/maintenance/schedules", "MAINTENANCE_SCHEDULE_CREATED", "ROOM", "MAINTENANCE_SCHEDULE", null],
  ["PATCH", "/api/staff/maintenance/schedules/:id", "MAINTENANCE_SCHEDULE_UPDATED", "ROOM", "MAINTENANCE_SCHEDULE", "id"],

  ["POST", "/api/staff/guests", "GUEST_CREATED", "GUEST", "GUEST", null],
  ["PATCH", "/api/staff/guests/:id", "GUEST_UPDATED", "GUEST", "GUEST", "id"],
  ["PATCH", "/api/staff/reviews/:id/active", "REVIEW_VISIBILITY_CHANGED", "GUEST", "REVIEW", "id"],

  ["POST", "/api/staff/employees", "EMPLOYEE_CREATED", "STAFF", "EMPLOYEE", null],
  ["PATCH", "/api/staff/employees/:id/password", "EMPLOYEE_PASSWORD_RESET", "STAFF", "EMPLOYEE", "id"],
  ["PATCH", "/api/staff/employees/:id", "EMPLOYEE_UPDATED", "STAFF", "EMPLOYEE", "id"],
  ["POST", "/api/staff/shifts/import/confirm", "SHIFTS_IMPORTED", "STAFF", "SHIFT", null],
  ["POST", "/api/staff/shifts", "SHIFT_ASSIGNED", "STAFF", "SHIFT", null],
  ["DELETE", "/api/staff/shifts/:assignmentId", "SHIFT_REMOVED", "STAFF", "SHIFT", "assignmentId"],
  ["PATCH", "/api/staff/attendance/:assignmentId", "ATTENDANCE_CORRECTED", "STAFF", "SHIFT", "assignmentId"],

  ["POST", "/api/staff/extra-services", "SERVICE_CREATED", "SYSTEM", "EXTRA_SERVICE", null],
  ["PATCH", "/api/staff/extra-services/:id", "SERVICE_UPDATED", "SYSTEM", "EXTRA_SERVICE", "id"],
  ["DELETE", "/api/staff/extra-services/:id", "SERVICE_DELETED", "SYSTEM", "EXTRA_SERVICE", "id"],
  ["PATCH", "/api/admin/settings/:section", "SETTINGS_UPDATED", "SYSTEM", "SETTING", "section"],
];

const compile = (path) => {
  const names = [];
  const source = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:(\w+)/g, (_, name) => { names.push(name); return "([^/]+)"; });
  return { regex: new RegExp(`^${source}/?$`), names };
};

export const AUDIT_RULES = Object.freeze(RULES.map(([method, path, action, category, entityType, idParam]) => Object.freeze({ method, path, action, category, entityType, idParam, ...compile(path) })));
export const AUDIT_CATEGORIES = Object.freeze(["BOOKING", "PAYMENT", "PRICING", "ROOM", "GUEST", "STAFF", "SYSTEM"]);
export const AUDIT_ACTIONS = Object.freeze([...new Set(RULES.map((rule) => rule[2]))]);

/** The log entry type for a request, or null when the request is not logged. */
export function matchAuditRule(method, pathname) {
  const upper = String(method).toUpperCase();
  for (const rule of AUDIT_RULES) {
    if (rule.method !== upper) continue;
    const match = rule.regex.exec(pathname);
    if (match) return { rule, params: Object.fromEntries(rule.names.map((name, i) => [name, decodeURIComponent(match[i + 1])])) };
  }
  return null;
}
