import {
  bearerSecurity, errorResponse, idParameter, jsonBody, pageParameter,
  protectedDescription, qParameter, responses, topLevelPaginatedResponse,
} from "./common.docs.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const id = idParameter("id", "Extra Service identifier.");
const listParameters = [
  pageParameter,
  {
    name: "limit", in: "query",
    description: "Items per page. Values above 100 are rejected.",
    schema: { type: "integer", minimum: 1, maximum: 100, default: 10 },
    example: 10,
  },
  qParameter("Searches Extra Service name only."),
  { name: "type", in: "query", required: false, schema: ref("ServiceType") },
];
const listResponses = {
  200: topLevelPaginatedResponse(ref("ExtraService")),
  400: errorResponse("Invalid page, limit, or Extra Service type"),
  401: errorResponse("Unauthenticated"),
  403: errorResponse("Forbidden"),
  500: errorResponse("Internal server error"),
};
const detailResponses = responses({
  data: ref("ExtraService"), errors: [400, 401, 403, 404, 500],
});

export const serviceSchemas = {
  ExtraService: {
    type: "object",
    required: ["id", "name", "description", "basePrice", "type"],
    additionalProperties: false,
    properties: {
      id: { type: "integer" },
      name: { type: "string" },
      description: { type: "string", nullable: true },
      basePrice: { type: "number", format: "double" },
      type: ref("ServiceType"),
    },
  },
  ExtraServiceCreateRequest: {
    type: "object", additionalProperties: false,
    required: ["name", "description", "basePrice", "type"],
    properties: {
      name: { type: "string", minLength: 1 },
      description: { type: "string", minLength: 1 },
      basePrice: { type: "number", minimum: 0, maximum: 99999999.99, multipleOf: 0.01 },
      type: ref("ServiceType"),
    },
  },
  ExtraServicePatchRequest: {
    type: "object", additionalProperties: false, minProperties: 1,
    properties: {
      name: { type: "string", minLength: 1 },
      description: { type: "string", minLength: 1 },
      basePrice: { type: "number", minimum: 0, maximum: 99999999.99, multipleOf: 0.01 },
      type: ref("ServiceType"),
    },
  },
};

const canonicalList = {
  tags: ["Staff - Extra Services"], security: bearerSecurity,
  description: protectedDescription(
    "EXTRA_SERVICE_READ",
    "Lists active Extra Services with one-based pagination and deterministic id DESC ordering.",
  ),
  parameters: listParameters, responses: listResponses,
};
const canonicalDetail = {
  tags: ["Staff - Extra Services"], security: bearerSecurity,
  description: protectedDescription(
    "EXTRA_SERVICE_READ",
    "Returns one active Extra Service. Missing and inactive records return not found.",
  ),
  parameters: [id], responses: detailResponses,
};
const canonicalCreate = {
  tags: ["Staff - Extra Services"], security: bearerSecurity,
  description: protectedDescription(
    "EXTRA_SERVICE_CREATE",
    "Creates an active Extra Service. Active canonical-name conflicts return 409.",
  ),
  requestBody: jsonBody("ExtraServiceCreateRequest", {
    name: "Airport Transfer", description: "Airport transport service",
    basePrice: 300000, type: "SERVICE",
  }),
  responses: responses({
    success: 201, data: ref("ExtraService"), errors: [400, 401, 403, 409, 500],
  }),
};
const canonicalUpdate = {
  tags: ["Staff - Extra Services"], security: bearerSecurity,
  description: protectedDescription(
    "EXTRA_SERVICE_UPDATE",
    "Partially updates one active Extra Service. At least one canonical field is required.",
  ),
  parameters: [id],
  requestBody: jsonBody("ExtraServicePatchRequest", { basePrice: 350000 }),
  responses: responses({ data: ref("ExtraService"), errors: [400, 401, 403, 404, 409, 500] }),
};
const canonicalDelete = {
  tags: ["Staff - Extra Services"], security: bearerSecurity,
  description: protectedDescription(
    "EXTRA_SERVICE_DELETE",
    "Soft-deletes one active Extra Service. Historical InvoiceItem snapshots remain unchanged.",
  ),
  parameters: [id],
  responses: responses({ data: { nullable: true }, errors: [400, 401, 403, 404, 500] }),
};

export const servicePaths = {
  "/api/staff/extra-services": { get: canonicalList, post: canonicalCreate },
  "/api/staff/extra-services/{id}": {
    get: canonicalDetail, patch: canonicalUpdate, delete: canonicalDelete,
  },
};
