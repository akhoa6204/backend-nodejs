import {
  bearerSecurity,
  limitParameter,
  pageParameter,
  protectedDescription,
  topLevelPaginatedResponse,
  errorResponse,
} from "./common.docs.js";
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
export const amenitySchemas = {
  AmenityResponse: {
    type: "object",
    required: ["id", "label"],
    properties: {
      id: { type: "string", example: "1" },
      label: { type: "string", example: "Wifi" },
    },
  },
};

const responses = {
  200: topLevelPaginatedResponse(ref("AmenityResponse")),
  400: errorResponse("Invalid pagination"),
  401: errorResponse("Unauthenticated"),
  403: errorResponse("Forbidden"),
  500: errorResponse("Internal server error"),
};

const operation = {
  tags: ["Staff - Amenities"],
  security: bearerSecurity,
  description: protectedDescription(
    "AMENITY_READ",
    "Returns the canonical read-only Amenity catalog. USER access is permission-based despite the staff namespace.",
  ),
  parameters: [pageParameter, limitParameter(50)],
  responses,
};

export const amenityPaths = {
  "/api/staff/amenities": { get: operation },
};
