import {
  bearerSecurity, dateQuery, errorResponse, idParameter, jsonBody,
  limitParameter, pageParameter, protectedDescription, topLevelPaginatedResponse,
  qParameter, responses, successResponse,
} from "./common.docs.js";

const schemaRef = (name) => ({ $ref: `#/components/schemas/${name}` });
const roomId = idParameter("id", "Room identifier.");
const roomTypeId = idParameter("id", "Room Type identifier.");
const roomTypeFilter = { name: "roomTypeId", in: "query", description: "Filter by Room Type ID.", schema: { type: "integer", minimum: 1 }, example: 1 };
const datePair = [dateQuery("startDate", "Calendar check-in date. Must be supplied together with endDate."), dateQuery("endDate", "Calendar check-out date. Must be supplied together with startDate.")];
const protectedErrors = [400, 401, 403, 404, 500];

const floorFilter = { name: "floor", in: "query", required: false, description: "Only rooms on this floor (staff lists).", schema: { type: "integer" } };
const roomListParameters = (limit) => [pageParameter, limitParameter(limit), qParameter("Searches Room.name only."), roomTypeFilter, ...datePair, floorFilter];
const roomTypeAdminParameters = [pageParameter, limitParameter(10), qParameter("Searches Room Type name and description.")];

const roomTypeMultipartBody = (schema, required = true) => ({
  required,
  content: {
    "multipart/form-data": {
      schema: {
        allOf: [
          { $ref: `#/components/schemas/${schema}` },
          { type: "object", properties: { images: { type: "array", maxItems: 10, items: { type: "string", format: "binary" }, description: "Up to 10 JPEG, PNG, or WebP images; maximum 5 MB per image." } } },
        ],
      },
      encoding: { amenities: { style: "form", explode: true }, imageIds: { style: "form", explode: true } },
    },
  },
});

export const roomSchemas = {
  Amenity: { type: "object", required: ["id", "code", "label"], properties: { id: { type: "integer" }, code: { type: "string" }, label: { type: "string" } } },
  RoomTypeImage: { type: "object", required: ["id", "url", "isPrimary"], properties: { id: { type: "integer" }, url: { type: "string" }, publicId: { type: "string", nullable: true, description: "Cloudinary public identifier; null for legacy local images." }, alt: { type: "string", nullable: true }, isPrimary: { type: "boolean" } } },
  RoomTypeImageResponse: { type: "object", deprecated: true, description: "Compatibility schema alias retained for existing OpenAPI consumers; use RoomTypeImage.", required: ["id", "url", "isPrimary"], properties: { id: { type: "integer" }, url: { type: "string" }, publicId: { type: "string", nullable: true }, alt: { type: "string", nullable: true }, isPrimary: { type: "boolean" } } },
  RoomType: {
    type: "object", required: ["id", "name", "capacity", "basePrice", "images", "amenities"],
    properties: {
      id: { type: "integer" }, name: { type: "string" }, description: { type: "string", nullable: true }, capacity: { type: "integer" }, basePrice: { type: "number" }, isActive: { type: "boolean" },
      discount: { type: "number" }, discountAmount: { type: "number" }, roomId: { type: "integer", nullable: true }, isAvailable: { type: "boolean" },
      amenities: { type: "array", items: schemaRef("Amenity") }, images: { type: "array", items: schemaRef("RoomTypeImage") }, roomTypeImages: { type: "array", items: schemaRef("RoomTypeImage") },
      createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" },
    },
  },
  Room: { type: "object", required: ["id", "status", "isActive", "roomType"], properties: { id: { type: "integer" }, name: { type: "string", nullable: true }, floor: { type: "integer", nullable: true, description: "Floor number; filled from numeric room names (301 -> 3) when not given." }, roomTypeId: { type: "integer" }, status: schemaRef("RoomStatus"), isActive: { type: "boolean" }, roomType: schemaRef("RoomType"), createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" } } },
  RoomCreateRequest: { type: "object", required: ["name", "roomTypeId"], additionalProperties: false, properties: { name: { type: "string", minLength: 1 }, roomTypeId: { type: "integer", minimum: 1 }, floor: { type: "integer", minimum: -5, maximum: 200, nullable: true } } },
  RoomPatchRequest: { type: "object", additionalProperties: false, properties: { name: { type: "string", minLength: 1 }, roomTypeId: { type: "integer", minimum: 1 }, floor: { type: "integer", minimum: -5, maximum: 200, nullable: true } } },
  RoomStatusRequest: { type: "object", required: ["status"], additionalProperties: false, properties: { status: schemaRef("RoomStatus") } },
  RoomTypeCreateRequest: { type: "object", required: ["name", "description", "basePrice"], properties: { name: { type: "string", minLength: 1 }, description: { type: "string", minLength: 1 }, capacity: { type: "integer", minimum: 1, default: 2 }, basePrice: { type: "number" }, amenities: { oneOf: [{ type: "array", items: { type: "integer" } }, { type: "string", description: "JSON-array string, for example [1,2]." }], description: "Accepted as repeated multipart fields or a JSON-array string." } } },
  RoomTypePatchRequest: { type: "object", properties: { name: { type: "string", minLength: 1 }, description: { type: "string", minLength: 1 }, capacity: { type: "integer", minimum: 1 }, basePrice: { type: "number" }, amenities: { oneOf: [{ type: "array", items: { type: "integer" } }, { type: "string" }], description: "When present, replaces all current amenities. Repeated fields and JSON-array strings are accepted." }, imageIds: { oneOf: [{ type: "array", items: { type: "integer" } }, { type: "string" }], description: "Existing image IDs to retain. When supplied, omitted existing images are removed; new uploads participate in the replacement lifecycle." } } },
  RoomAvailability: { type: "object", required: ["roomId"], properties: { roomId: { type: "integer" } } },
  RoomTypeReview: { type: "object", properties: { id: { type: "integer" }, overall: { type: "number" }, comment: { type: "string", nullable: true }, createdAt: { type: "string", format: "date-time" }, displayName: { type: "string" } } },
  RoomTypeReviewStats: { type: "object", properties: { total: { type: "integer" }, average: { type: "object", additionalProperties: { type: "number", nullable: true } } } },
};

const publicList = (tag, item, parameters) => ({ tags: [tag], parameters, responses: { 200: topLevelPaginatedResponse(schemaRef(item)), 400: errorResponse("Invalid filters"), 500: errorResponse("Internal server error") } });
const protectedList = (tag, item, parameters, permission) => ({ tags: [tag], security: bearerSecurity, description: protectedDescription(permission), parameters, responses: { 200: topLevelPaginatedResponse(schemaRef(item)), 400: errorResponse("Invalid filters"), 401: errorResponse("Unauthenticated"), 403: errorResponse("Forbidden"), 500: errorResponse("Internal server error") } });
const protectedDetail = (tag, item, permission, parameter) => ({ tags: [tag], security: bearerSecurity, description: protectedDescription(permission), parameters: [parameter], responses: responses({ data: schemaRef(item), errors: protectedErrors }) });

export const roomPaths = {
  "/api/rooms": { get: publicList("Public - Rooms", "Room", roomListParameters(6)) },
  "/api/rooms/{id}": { get: { tags: ["Public - Rooms"], parameters: [roomId], responses: responses({ data: schemaRef("Room"), errors: [400, 404, 500] }) } },
  "/api/admin/rooms": {
    get: protectedList("Admin - Rooms", "Room", roomListParameters(10), "ROOM_READ"),
    post: { tags: ["Admin - Rooms"], security: bearerSecurity, description: protectedDescription("ROOM_CREATE"), requestBody: jsonBody("RoomCreateRequest", { name: "101", roomTypeId: 1 }), responses: responses({ data: schemaRef("Room"), errors: [400, 401, 403, 404, 409, 500] }) },
  },
  "/api/admin/rooms/{id}": {
    get: protectedDetail("Admin - Rooms", "Room", "ROOM_READ", roomId),
    patch: { tags: ["Admin - Rooms"], security: bearerSecurity, description: protectedDescription("ROOM_UPDATE"), parameters: [roomId], requestBody: jsonBody("RoomPatchRequest", { name: "A102", roomTypeId: 3 }), responses: responses({ data: schemaRef("Room"), errors: [400, 401, 403, 404, 409, 500] }) },
    delete: { tags: ["Admin - Rooms"], security: bearerSecurity, description: protectedDescription("ROOM_DELETE"), parameters: [roomId], responses: responses({ errors: [400, 401, 403, 404, 500] }) },
  },
  "/api/admin/rooms/{id}/status": { patch: { tags: ["Admin - Rooms"], security: bearerSecurity, description: protectedDescription("ROOM_UPDATE"), parameters: [roomId], requestBody: jsonBody("RoomStatusRequest", { status: "OUT_OF_SERVICE" }), responses: responses({ data: schemaRef("Room"), errors: [400, 401, 403, 404, 500] }) } },
  "/api/staff/rooms": { get: protectedList("Staff - Rooms", "Room", roomListParameters(10), "ROOM_READ") },
  "/api/staff/rooms/{id}": { get: protectedDetail("Staff - Rooms", "Room", "ROOM_READ", roomId) },
  "/api/staff/rooms/{id}/status": { patch: { tags: ["Staff - Rooms"], security: bearerSecurity, description: protectedDescription("ROOM_UPDATE"), parameters: [roomId], requestBody: jsonBody("RoomStatusRequest", { status: "VACANT_CLEAN" }), responses: responses({ data: schemaRef("Room"), errors: [400, 401, 403, 404, 500] }) } },

  "/api/room-types": { get: publicList("Public - Room Types", "RoomType", [pageParameter, limitParameter(10), qParameter("Searches Room Type name and description."), { name: "capacity", in: "query", schema: { type: "integer", minimum: 1 }, description: "Required together with a date pair to include roomId/isAvailable." }, { name: "sortBy", in: "query", schema: { type: "string", enum: ["id", "name", "basePrice", "capacity", "createdAt"], default: "basePrice" } }, { name: "sortOrder", in: "query", schema: { type: "string", enum: ["asc", "desc"], default: "asc" } }, { name: "sort", in: "query", schema: { type: "string", enum: ["price-desc"] }, description: "Existing shorthand that forces descending order; other values are accepted but have no special effect." }, ...datePair]) },
  "/api/room-types/{id}": { get: { tags: ["Public - Room Types"], parameters: [roomTypeId], responses: responses({ data: schemaRef("RoomType"), errors: [400, 404, 500] }) } },
  "/api/room-types/{id}/availability": { get: { tags: ["Public - Room Types"], parameters: [roomTypeId, dateQuery("checkIn", "Required check-in date.", true), dateQuery("checkOut", "Required check-out date.", true)], responses: responses({ data: schemaRef("RoomAvailability"), errors: [400, 404, 500] }) } },
  "/api/admin/room-types": {
    get: protectedList("Admin - Room Types", "RoomType", roomTypeAdminParameters, "ROOM_TYPE_READ"),
    post: { tags: ["Admin - Room Types"], security: bearerSecurity, description: protectedDescription("ROOM_TYPE_CREATE", "Creates a Room Type and streams new images to Cloudinary. Accepted image MIME types: image/jpeg, image/png, image/webp; maximum 10 files and 5 MB each."), requestBody: roomTypeMultipartBody("RoomTypeCreateRequest"), responses: responses({ data: schemaRef("RoomType"), errors: [400, 401, 403, 404, 409, 500] }) },
  },
  "/api/admin/room-types/{id}": {
    get: protectedDetail("Admin - Room Types", "RoomType", "ROOM_TYPE_READ", roomTypeId),
    patch: { tags: ["Admin - Room Types"], security: bearerSecurity, description: protectedDescription("ROOM_TYPE_UPDATE", "Partial multipart update. amenities presence replaces amenities; imageIds retains selected existing images; uploads participate in replacement."), parameters: [roomTypeId], requestBody: roomTypeMultipartBody("RoomTypePatchRequest", false), responses: responses({ data: schemaRef("RoomType"), errors: [400, 401, 403, 404, 409, 500] }) },
    delete: { tags: ["Admin - Room Types"], security: bearerSecurity, description: protectedDescription("ROOM_TYPE_DELETE"), parameters: [roomTypeId], responses: responses({ errors: [400, 401, 403, 404, 409, 500] }) },
  },
  "/api/staff/room-types": { get: protectedList("Staff - Room Types", "RoomType", roomTypeAdminParameters, "ROOM_TYPE_READ") },
  "/api/staff/room-types/{id}": { get: protectedDetail("Staff - Room Types", "RoomType", "ROOM_TYPE_READ", roomTypeId) },
};
