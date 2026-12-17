import { bearerSecurity, errorResponse, jsonBody, protectedDescription, successResponse } from "./common.docs.js";
import { SETTING_DEFAULTS, SETTING_GROUPS } from "../validators/setting.validator.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

const time = { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", example: "14:00" };
const percent = { type: "number", minimum: 0, maximum: 100 };
const money = { type: "number", minimum: 0 };

const groupSchemaName = {
  hotel: "HotelSettings",
  bookingPolicy: "BookingPolicySettings",
  taxFee: "TaxFeeSettings",
  payment: "PaymentSettings",
  emailTemplates: "EmailTemplateSettings",
};

export const settingSchemas = {
  HotelSettings: {
    type: "object",
    description: "Hotel information printed on invoices, emails and the guest website.",
    properties: {
      name: { type: "string" },
      taxCode: { type: "string", nullable: true },
      address: { type: "string" },
      phone: { type: "string" },
      email: { type: "string", format: "email" },
      logoUrl: { type: "string", nullable: true },
    },
    example: SETTING_DEFAULTS.hotel,
  },
  BookingPolicySettings: {
    type: "object",
    description: "Check-in/out times, deposit, cancellation, children and front desk rules.",
    properties: {
      checkInTime: time,
      checkOutTime: time,
      lateCheckOut: {
        type: "object",
        properties: { feePercent: percent, until: time, fullNightAfter: time },
      },
      depositPercent: percent,
      holdWithoutDepositUntil: time,
      autoCancelUnpaidHold: { type: "boolean" },
      freeCancellationHours: { type: "integer", minimum: 0 },
      lateCancellationMaxNights: { type: "integer", minimum: 0 },
      noShowAt: time,
      refundOutsidePolicyRequiresApproval: { type: "boolean" },
      children: {
        type: "object",
        properties: {
          freeUnderAge: { type: "integer", minimum: 0 },
          discountedUnderAge: { type: "integer", minimum: 0 },
          discountedBreakfastPercent: percent,
        },
      },
      extraBedPrice: money,
      requireIdForBooker: { type: "boolean" },
      requireIdForCompanions: { type: "boolean" },
      requireInspectionBeforeCheckout: { type: "boolean" },
      waiverRequiresApproval: { type: "boolean" },
    },
    example: SETTING_DEFAULTS.bookingPolicy,
  },
  TaxFeeSettings: {
    type: "object",
    description: "VAT and service charge. With vatBase AMOUNT_PLUS_SERVICE, VAT is charged on amount + service charge.",
    properties: {
      vatPercent: percent,
      serviceChargePercent: percent,
      vatBase: { type: "string", enum: ["AMOUNT", "AMOUNT_PLUS_SERVICE"] },
      roundingUnit: { type: "integer", minimum: 1 },
      eInvoice: {
        type: "object",
        properties: {
          templateCode: { type: "string", nullable: true },
          provider: { type: "string", nullable: true },
        },
      },
    },
    example: SETTING_DEFAULTS.taxFee,
  },
  PaymentSettings: {
    type: "object",
    description: "Accepted payment methods and cash drawer rules.",
    properties: {
      methods: {
        type: "object",
        properties: Object.fromEntries(["CASH", "TRANSFER", "CARD", "ONLINE"].map((method) => [method, { type: "boolean" }])),
      },
      cashFloat: money,
      allowedCashVariance: money,
    },
    example: SETTING_DEFAULTS.payment,
  },
  EmailTemplateSettings: {
    type: "object",
    description: "Guest email templates. Subject and body accept {{guestName}}, {{bookingCode}}, {{hotelName}}, {{hotelPhone}}, {{roomType}}, {{checkIn}}, {{checkOut}}, {{checkInTime}}, {{bookingLink}}, {{reviewLink}}, {{cancelReason}}.",
    properties: Object.fromEntries(["arrivalReminder", "cancellation", "reviewInvite"].map((key) => [key, {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
        ...(key === "arrivalReminder" ? { daysBefore: { type: "integer", minimum: 1, maximum: 7 } } : {}),
        ...(key === "reviewInvite" ? { daysAfter: { type: "integer", minimum: 0, maximum: 7 } } : {}),
        subject: { type: "string", maxLength: 200 },
        body: { type: "string", maxLength: 5000 },
      },
    }])),
    example: SETTING_DEFAULTS.emailTemplates,
  },
  EmailTemplatePreviewRequest: {
    type: "object",
    required: ["type"],
    properties: {
      type: { type: "string", enum: ["ARRIVAL_REMINDER", "CANCELLATION", "REVIEW_INVITE"] },
      subject: { type: "string", maxLength: 200 },
      body: { type: "string", maxLength: 5000 },
    },
  },
  AllSettings: {
    type: "object",
    properties: Object.fromEntries(SETTING_GROUPS.map((group) => [group, ref(groupSchemaName[group])])),
  },
  PublicSettings: {
    type: "object",
    properties: {
      hotel: ref("HotelSettings"),
      bookingPolicy: {
        type: "object",
        properties: {
          checkInTime: time,
          checkOutTime: time,
          depositPercent: percent,
          freeCancellationHours: { type: "integer" },
          children: { type: "object" },
          extraBedPrice: money,
        },
      },
    },
  },
};

const protectedErrors = {
  401: errorResponse("Unauthenticated"),
  403: errorResponse("Forbidden"),
  500: errorResponse("Internal server error"),
};

const groupPaths = Object.fromEntries(SETTING_GROUPS.flatMap((group) => [
  [`/api/staff/settings/${group}`, {
    get: {
      tags: ["Staff - Settings"],
      summary: `Read the ${group} settings`,
      security: bearerSecurity,
      description: protectedDescription("SETTING_READ", "Saved values merged over defaults."),
      responses: { 200: successResponse(ref(groupSchemaName[group])), ...protectedErrors },
    },
  }],
  [`/api/admin/settings/${group}`, {
    patch: {
      tags: ["Admin - Settings"],
      summary: `Update the ${group} settings`,
      security: bearerSecurity,
      description: protectedDescription(
        "SETTING_UPDATE",
        "Partial update: send only the keys to change. Nested objects are merged. Unknown keys are rejected with INVALID_SETTING.",
      ),
      requestBody: jsonBody(groupSchemaName[group]),
      responses: {
        200: successResponse(ref(groupSchemaName[group]), "Settings updated successfully"),
        400: errorResponse("INVALID_SETTING"),
        ...protectedErrors,
      },
    },
  }],
]));

export const settingPaths = {
  "/api/settings/public": {
    get: {
      tags: ["Public - Settings"],
      summary: "Hotel info and guest-facing booking policy",
      security: [],
      responses: { 200: successResponse(ref("PublicSettings")), 500: errorResponse("Internal server error") },
    },
  },
  "/api/staff/settings": {
    get: {
      tags: ["Staff - Settings"],
      summary: "Read every settings group",
      security: bearerSecurity,
      description: protectedDescription("SETTING_READ"),
      responses: { 200: successResponse(ref("AllSettings")), ...protectedErrors },
    },
  },
  "/api/staff/settings/roles": {
    get: {
      tags: ["Staff - Settings"],
      summary: "What each staff role can do",
      security: bearerSecurity,
      description: "ADMIN or MANAGER. Capabilities (bookings, payments, refunds, pricing, reports, …) with FULL, READ or NONE per role, derived from the role permissions in code.",
      responses: {
        200: successResponse({ type: "object", properties: { roles: { type: "array", items: { type: "string" } }, capabilities: { type: "array", items: { type: "object", properties: { key: { type: "string" }, access: { type: "object", additionalProperties: { type: "string", enum: ["FULL", "READ", "NONE"] } } } } } } }),
        ...protectedErrors,
      },
    },
  },
  "/api/admin/settings/emailTemplates/preview": {
    post: {
      tags: ["Admin - Settings"],
      summary: "Preview a guest email template with sample booking data",
      security: bearerSecurity,
      description: protectedDescription("SETTING_UPDATE", "Uses subject/body from the request when given, otherwise the saved template."),
      requestBody: jsonBody("EmailTemplatePreviewRequest", { type: "ARRIVAL_REMINDER" }),
      responses: {
        200: successResponse({ type: "object", properties: { subject: { type: "string" }, html: { type: "string" }, text: { type: "string" } } }),
        400: errorResponse("INVALID_EMAIL_TYPE"),
        ...protectedErrors,
      },
    },
  },
  ...groupPaths,
};
