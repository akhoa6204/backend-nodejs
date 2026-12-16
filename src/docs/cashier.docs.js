import { bearerSecurity, errorResponse, jsonBody, protectedDescription, responses } from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const errors = (entries) => Object.fromEntries(entries.map(([status, description]) => [status, errorResponse(description)]));
const auth = [[401, "Unauthenticated"], [403, "Missing permission"], [500, "Internal server error"]];
const amountByMethod = { type: "object", properties: { amount: { type: "number" }, count: { type: "integer" }, pending: { type: "integer" } } };

export const cashierSchemas = {
  CashierTransaction: {
    type: "object",
    properties: {
      id: { type: "integer" }, at: { type: "string", format: "date-time" }, invoiceId: { type: "integer", nullable: true }, invoiceCode: { type: "string", nullable: true },
      bookingId: { type: "integer", nullable: true }, bookingCode: { type: "string", nullable: true }, guestName: { type: "string", nullable: true }, room: { type: "string", nullable: true },
      type: { type: "string", enum: ["DEPOSIT", "ROOM_PAYMENT", "SERVICE_PAYMENT", "REFUND"] }, method: { type: "string" }, amount: { type: "number" }, status: { type: "string" },
      state: { type: "string", enum: ["PAID", "DEPOSIT", "PENDING", "AWAITING_RECONCILIATION", "FAILED", "REFUNDED", "REFUND_PENDING"] }, refundReason: { type: "string", nullable: true },
    },
  },
  CashierDebt: {
    type: "object",
    properties: {
      invoiceId: { type: "integer" }, invoiceCode: { type: "string" }, bookingId: { type: "integer" }, bookingCode: { type: "string" }, guestName: { type: "string" }, room: { type: "string", nullable: true },
      bookingStatus: { type: "string" }, checkOutDate: { type: "string", format: "date" }, checkOutToday: { type: "boolean" }, amount: { type: "number" },
    },
  },
  CashierShiftClose: {
    type: "object",
    properties: {
      id: { type: "integer" }, closedAt: { type: "string", format: "date-time" }, closedById: { type: "integer", nullable: true }, openingCash: { type: "number" }, cashIn: { type: "number" },
      cashOut: { type: "number" }, expectedCash: { type: "number" }, countedCash: { type: "number" }, difference: { type: "number" }, note: { type: "string", nullable: true },
    },
  },
  CashierDay: {
    type: "object",
    properties: {
      date: { type: "string", format: "date" },
      collected: { type: "object", properties: { amount: { type: "number" }, count: { type: "integer" } } },
      byMethod: { type: "object", properties: { TRANSFER: amountByMethod, CARD: amountByMethod, CASH: amountByMethod } },
      outstanding: { type: "object", properties: { amount: { type: "number" }, count: { type: "integer" } } },
      counts: { type: "object", properties: { transactions: { type: "integer" }, invoices: { type: "integer" }, refunds: { type: "integer" } } },
      transactions: { type: "array", items: ref("CashierTransaction") },
      debts: { type: "array", items: ref("CashierDebt") },
      drawer: { type: "object", properties: { openingCash: { type: "number" }, cashIn: { type: "number" }, cashOut: { type: "number" }, expectedCash: { type: "number" } } },
      allowedCashVariance: { type: "number" },
      shiftClose: { allOf: [ref("CashierShiftClose")], nullable: true },
    },
  },
  CashierShiftCloseRequest: {
    type: "object", required: ["countedCash"], additionalProperties: false,
    properties: { date: { type: "string", format: "date" }, countedCash: { type: "number", minimum: 0 }, note: { type: "string", maxLength: 255, description: "Required when the difference is above the allowed variance." } },
  },
  EInvoiceRequest: {
    type: "object", required: ["invoiceId", "buyerType"], additionalProperties: false,
    properties: {
      invoiceId: { type: "integer", minimum: 1 }, buyerType: { type: "string", enum: ["PERSONAL", "COMPANY"] }, buyerName: { type: "string", maxLength: 160 },
      taxCode: { type: "string", description: "10 or 13 digits, required for COMPANY." }, address: { type: "string", maxLength: 255 }, email: { type: "string", format: "email" },
    },
  },
  EInvoice: {
    type: "object",
    properties: {
      id: { type: "integer" }, invoiceId: { type: "integer" }, number: { type: "string", example: "0001245" }, series: { type: "string", example: "1C26TDS" }, buyerType: { type: "string" },
      buyerName: { type: "string" }, taxCode: { type: "string", nullable: true }, address: { type: "string", nullable: true }, email: { type: "string", nullable: true }, amount: { type: "number" },
      issuedAt: { type: "string", format: "date-time" },
    },
  },
};

const tag = ["Staff - Cashier"];

export const cashierPaths = {
  "/api/staff/cashier": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("PAYMENT_READ", "Totals, transactions, debts and the cash drawer for one business day (Asia/Ho_Chi_Minh)."),
      parameters: [{ name: "date", in: "query", schema: { type: "string", format: "date" }, description: "Defaults to today." }],
      responses: { 200: responses({ data: ref("CashierDay") })[200], ...errors([[400, "Invalid date"], ...auth]) },
    },
  },
  "/api/staff/cashier/lookup": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("PAYMENT_READ", "Find bookings by booking code, invoice code or guest name, with what is owed and refundable."),
      parameters: [{ name: "q", in: "query", required: true, schema: { type: "string", minLength: 3 } }],
      responses: { 200: responses({ data: { type: "array", items: { type: "object" } } })[200], ...errors([[400, "q too short"], ...auth]) },
    },
  },
  "/api/staff/cashier/shift-close": {
    post: {
      tags: tag, security: bearerSecurity, description: protectedDescription("PAYMENT_UPDATE", "Records the counted cash. Expected = cash float (settings) + cash collected - cash refunded."),
      requestBody: jsonBody("CashierShiftCloseRequest", { countedCash: 6650000 }),
      responses: { 201: responses({ success: 201, data: ref("CashierShiftClose") })[201], ...errors([[400, "Invalid body or note required"], ...auth]) },
    },
  },
  "/api/staff/cashier/e-invoices": {
    post: {
      tags: tag, security: bearerSecurity, description: protectedDescription("INVOICE_UPDATE", "Records the VAT invoice details and number for an invoice. Not yet sent to an e-invoice provider."),
      requestBody: jsonBody("EInvoiceRequest", { invoiceId: 1, buyerType: "COMPANY", buyerName: "Công ty TNHH Biển Xanh", taxCode: "0401234567", address: "22 Bạch Đằng, Đà Nẵng", email: "ketoan@bienxanh.vn" }),
      responses: { 201: responses({ success: 201, data: ref("EInvoice") })[201], ...errors([[400, "Invalid body"], [404, "Invoice not found"], [409, "Already issued or cancelled"], ...auth]) },
    },
  },
};
