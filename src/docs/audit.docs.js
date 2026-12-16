import { bearerSecurity, errorResponse, limitParameter, pageParameter, protectedDescription, qParameter, responses, topLevelPaginatedResponse } from "./common.docs.js";
import { AUDIT_ACTIONS, AUDIT_CATEGORIES } from "../constants/audit-actions.js";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const errors = (entries) => Object.fromEntries(entries.map(([status, description]) => [status, errorResponse(description)]));
const auth = [[401, "Unauthenticated"], [403, "Missing permission"], [500, "Internal server error"]];
const tag = ["Staff - Activity Log"];

export const auditSchemas = {
  AuditLog: {
    type: "object",
    properties: {
      id: { type: "integer" },
      at: { type: "string", format: "date-time" },
      actor: { type: "object", nullable: true, properties: { id: { type: "integer" }, fullName: { type: "string", nullable: true }, roleName: { type: "string", nullable: true } } },
      action: { type: "string", enum: AUDIT_ACTIONS },
      category: { type: "string", enum: AUDIT_CATEGORIES },
      entityType: { type: "string" },
      entityId: { type: "string", nullable: true },
      method: { type: "string" },
      path: { type: "string" },
      details: { type: "object", nullable: true, description: "request: the request body with secrets masked; result: id, code or name of the changed record." },
      ip: { type: "string", nullable: true },
    },
  },
};

export const auditPaths = {
  "/api/staff/audit-logs": {
    get: {
      tags: tag, security: bearerSecurity,
      description: protectedDescription("AUDIT_LOG_READ", "Who changed what and when, newest first. Written after each successful staff change such as cancelling a booking, changing prices or refunding."),
      parameters: [
        pageParameter, limitParameter(30), qParameter("Matches the person's name, the record id or the API path."),
        { name: "category", in: "query", schema: { type: "string", enum: AUDIT_CATEGORIES } },
        { name: "action", in: "query", schema: { type: "string", enum: AUDIT_ACTIONS } },
        { name: "actorId", in: "query", schema: { type: "integer" } },
        { name: "entityType", in: "query", schema: { type: "string" } },
        { name: "entityId", in: "query", schema: { type: "string" } },
        { name: "from", in: "query", schema: { type: "string", format: "date" }, description: "First day, hotel time." },
        { name: "to", in: "query", schema: { type: "string", format: "date" }, description: "Last day, hotel time." },
      ],
      responses: { 200: topLevelPaginatedResponse(ref("AuditLog")), ...errors([[400, "Invalid filter or pagination"], ...auth]) },
    },
  },
  "/api/staff/audit-logs/filters": {
    get: {
      tags: tag, security: bearerSecurity, description: protectedDescription("AUDIT_LOG_READ", "People who appear in the log and the entry count per category."),
      responses: {
        200: responses({ data: { type: "object", properties: { actors: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, fullName: { type: "string" }, roleName: { type: "string" }, count: { type: "integer" } } } }, categories: { type: "object", additionalProperties: { type: "integer" } } } } })[200],
        ...errors(auth),
      },
    },
  },
};
