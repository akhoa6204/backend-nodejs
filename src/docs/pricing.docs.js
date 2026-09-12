import { errorResponse, jsonBody, optionalBearerSecurity, responses } from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
export const pricingSchemas = {
  PricingRequest: { type: "object", required: ["roomId", "checkIn", "checkOut"], additionalProperties: false, properties: { roomId: { type: "integer", minimum: 1 }, checkIn: { type: "string", format: "date" }, checkOut: { type: "string", format: "date" }, promoCode: { type: "string", nullable: true } }, description: "Current Node Pricing contract. Booking creation separately uses checkInDate/checkOutDate/promotionCode." },
  PricingQuoteRequest: ref("PricingRequest"),
  PricingResult: { type: "object", required: ["nights", "basePrice", "subtotal", "autoDiscount", "totalDiscount", "finalTotal", "promotionDiscount", "autoPromotion", "promotion"], properties: { nights: { type: "integer", minimum: 1 }, basePrice: { type: "number" }, subtotal: { type: "number" }, autoDiscount: { type: "number" }, totalDiscount: { type: "number" }, finalTotal: { type: "number" }, promotionDiscount: { type: "number" }, autoPromotion: { ...ref("Promotion"), nullable: true }, promotion: { ...ref("Promotion"), nullable: true } } },
};
export const pricingPaths = {
  "/api/rooms/quote": {
    post: {
      tags: ["Pricing"],
      security: optionalBearerSecurity,
      description: "Authentication is optional; an invalid or revoked supplied token returns 401. Quote calculation does not reserve Promotion quota.",
      requestBody: jsonBody("PricingRequest", { roomId: 1, checkIn: "2026-09-10", checkOut: "2026-09-12", promoCode: "SUMMER" }),
      responses: {
        200: responses({ data: ref("PricingResult") })[200],
        400: errorResponse("Missing or invalid dates, Room not found, or Promotion ineligible"),
        401: errorResponse("Invalid optional Bearer token"),
        500: errorResponse("Internal server error"),
      },
    },
  },
};
