const successResponse = (description, example) => ({
  description,
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/SuccessResponse" },
      example,
    },
  },
});

const errorResponse = (description, statusExample) => ({
  description,
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/ErrorResponse" },
      example: {
        success: false,
        message: statusExample
          ?? (/server|internal|failure/i.test(description) ? "Internal server error" : description),
      },
    },
  },
});

const tokenBody = {
  required: true,
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/TokenRequest" },
      example: { token: "eyJhbGciOiJIUzI1NiJ9..." },
    },
  },
};

const resetRequestOperation = () => ({
  tags: ["Authentication"],
  summary: "Request a password reset",
  description:
    "For an existing account, replaces any prior challenge with a six-digit code valid for 15 minutes and sends localized reset email. Locale defaults to VI.",
  requestBody: {
    required: true,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/PasswordResetRequest" },
        example: { email: "guest@example.com", locale: "VI" },
      },
    },
  },
  responses: {
    200: successResponse("Reset request created", {
      success: true,
      message: "Successfully created password reset request",
      data: null,
    }),
    400: errorResponse("Email is required"),
    404: errorResponse("User not found"),
    500: errorResponse("Server failure", "Internal server error"),
  },
});

const resetConfirmOperation = () => ({
  tags: ["Authentication"],
  summary: "Reset password",
  description:
    "Uses a valid reset code to replace the password and marks the code as consumed. The legacy newPassword field is also accepted.",
  requestBody: {
    required: true,
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/PasswordResetConfirmRequest" },
        example: { token: "123456", password: "new-password" },
      },
    },
  },
  responses: {
    200: successResponse("Password reset", {
      success: true,
      message: "Successfully reset password",
      data: null,
    }),
    400: errorResponse("Missing, invalid, expired, or already-consumed reset token"),
    500: errorResponse("Server failure", "Internal server error"),
  },
});

export const authSchemas = {
  SuccessResponse: {
    type: "object",
    required: ["success", "message", "data"],
    properties: {
      success: { type: "boolean", example: true },
      message: { type: "string", example: "OK" },
      data: { nullable: true },
    },
  },
  RegisterRequest: {
    type: "object",
    required: ["fullName", "email", "password", "phone"],
    properties: {
      fullName: { type: "string", minLength: 1, example: "Nguyen Van A" },
      email: { type: "string", format: "email", example: "guest@example.com" },
      password: { type: "string", format: "password", minLength: 8, example: "password123" },
      phone: { type: "string", pattern: "^[0-9]{10}$", example: "0900000000" },
      dob: {
        type: "string",
        format: "date",
        nullable: true,
        description: "Optional. If supplied, the user must be at least 18 years old.",
        example: "2000-01-01",
      },
    },
  },
  LoginRequest: {
    type: "object",
    required: ["email", "password"],
    properties: {
      email: { type: "string", format: "email", example: "guest@example.com" },
      password: { type: "string", format: "password", example: "password123" },
    },
  },
  TokenRequest: {
    type: "object",
    required: ["token"],
    properties: {
      token: { type: "string", description: "Signed HS256 JWT" },
    },
  },
  PasswordResetRequest: {
    type: "object",
    required: ["email"],
    properties: {
      email: { type: "string", example: "guest@example.com" },
      locale: { type: "string", enum: ["VI", "EN"], default: "VI" },
    },
  },
  PasswordResetConfirmRequest: {
    type: "object",
    required: ["token"],
    anyOf: [{ required: ["password"] }, { required: ["newPassword"] }],
    properties: {
      token: { type: "string", pattern: "^[0-9]{6}$", example: "123456" },
      password: { type: "string", format: "password", example: "new-password" },
      newPassword: {
        type: "string",
        format: "password",
        description: "Legacy alias for password",
      },
    },
  },
  AuthUser: {
    type: "object", required: ["id", "fullName", "email", "role"],
    properties: {
      id: { type: "integer", minimum: 1 }, fullName: { type: "string" }, email: { type: "string", format: "email" },
      phone: { type: "string", nullable: true }, role: { type: "string", enum: ["CUSTOMER", "ADMIN", "MANAGER", "RECEPTION", "HOUSEKEEPING"] },
      roleName: { type: "string", enum: ["USER", "ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"] }, active: { type: "boolean" },
    },
  },
  ProfileUser: {
    type: "object",
    required: ["id", "fullName", "email", "phone", "dob", "roleName", "active"],
    additionalProperties: false,
    properties: {
      id: { type: "integer", minimum: 1 },
      fullName: { type: "string" },
      email: { type: "string", format: "email" },
      phone: { type: "string", pattern: "^[0-9]{10}$", nullable: true },
      dob: { type: "string", format: "date", nullable: true },
      roleName: { type: "string", enum: ["USER", "ADMIN", "MANAGER", "RECEPTIONIST", "HOUSEKEEPING"] },
      active: { type: "boolean" },
    },
  },
  AccountUpdateRequest: {
    type: "object", minProperties: 1, additionalProperties: false,
    properties: {
      fullName: { type: "string", minLength: 1 },
      email: { type: "string", format: "email" },
      phone: { type: "string", pattern: "^[0-9]{10}$" },
      dob: { type: "string", format: "date" },
    },
  },
  ChangePasswordRequest: {
    type: "object", required: ["currentPassword", "newPassword"], additionalProperties: false,
    properties: { currentPassword: { type: "string", format: "password" }, newPassword: { type: "string", format: "password", minLength: 8 } },
  },
};

const profileGetOperation = () => ({
  tags: ["My Profile"], summary: "Get the current user's profile", security: [{ bearerAuth: [] }],
  responses: {
    200: successResponse("Current profile", { success: true, message: "OK", data: { id: 1, fullName: "Nguyen Van A", email: "guest@example.com", phone: "0900000000", dob: "2000-01-01", roleName: "USER", active: true } }),
    401: errorResponse("Unauthenticated"), 404: errorResponse("User not found"), 500: errorResponse("Server failure"),
  },
});

const profilePatchOperation = () => ({
  tags: ["My Profile"], summary: "Partially update the current user's profile", security: [{ bearerAuth: [] }],
  requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/AccountUpdateRequest" } } } },
  responses: {
    200: successResponse("Profile updated", { success: true, message: "Profile updated successfully", data: { id: 1, fullName: "Nguyen Van A", email: "guest@example.com", phone: "0900000000", dob: "2000-01-01", roleName: "USER", active: true } }),
    400: errorResponse("Invalid profile fields"), 401: errorResponse("Unauthenticated"), 404: errorResponse("User not found"), 409: errorResponse("Email already exists"), 500: errorResponse("Server failure"),
  },
});

const profilePasswordOperation = () => ({
  tags: ["My Profile"], summary: "Change the current user's password", security: [{ bearerAuth: [] }],
  requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ChangePasswordRequest" }, example: { currentPassword: "current-password", newPassword: "new-password" } } } },
  responses: { 200: successResponse("Password changed", { success: true, message: "Password updated successfully", data: null }), 400: errorResponse("Invalid current or new password"), 401: errorResponse("Unauthenticated"), 404: errorResponse("User not found"), 500: errorResponse("Server failure") },
});

export const authPaths = {
  "/api/me": {
    get: profileGetOperation(),
    patch: profilePatchOperation(),
  },
  "/api/me/password": {
    patch: profilePasswordOperation(),
  },
  "/api/auth/register": {
    post: {
      tags: ["Authentication"],
      summary: "Register a customer account",
      description:
        "Atomically creates the User and Customer records. DOB is optional; when supplied the user must be at least 18.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/RegisterRequest" },
            example: {
              fullName: "Nguyen Van A",
              email: "guest@example.com",
              password: "password123",
              phone: "0900000000",
              dob: "2000-01-01",
            },
          },
        },
      },
      responses: {
        200: successResponse("Account registered", {
          success: true,
          message: "Đăng ký tài khoản thành công",
          data: {
            id: 1,
            fullName: "Nguyen Van A",
            email: "guest@example.com",
            phone: "0900000000",
            dob: "2000-01-01T00:00:00.000Z",
            role: { name: "USER", description: null, permissions: [] },
          },
        }),
        400: errorResponse("Validation failure", "Phone must be 10 digits"),
        409: errorResponse("Email already exists"),
        500: errorResponse("Server failure", "Internal server error"),
      },
    },
  },
  "/api/auth/login": {
    post: {
      tags: ["Authentication"],
      summary: "Authenticate a user",
      description:
        "Verifies credentials and active state, then returns an HS256 JWT with sub, iss, iat, exp, jti, scope, role, and roleName claims.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/LoginRequest" },
            example: { email: "guest@example.com", password: "password123" },
          },
        },
      },
      responses: {
        200: successResponse("Authenticated", {
          success: true,
          message: "Đăng nhập thành công",
          data: {
            authenticated: true,
            token: "eyJhbGciOiJIUzI1NiJ9...",
            user: {
              id: 1,
              fullName: "Nguyen Van A",
              email: "guest@example.com",
              phone: "0900000000",
              role: "CUSTOMER",
              roleName: "USER",
              active: true,
            },
          },
        }),
        400: errorResponse("Valid email and password are required", "Invalid request"),
        401: errorResponse("Invalid password or inactive account", "Unauthenticated"),
        404: errorResponse("User not found"),
        500: errorResponse("Server failure", "Internal server error"),
      },
    },
  },
  "/api/auth/introspect": {
    post: {
      tags: ["Authentication"],
      summary: "Introspect an access token",
      description: "Returns valid false for malformed, expired, revoked, missing-user, inactive-user, or unrepresentable-role tokens.",
      requestBody: tokenBody,
      responses: {
        200: successResponse("Token validity", {
          success: true,
          message: "OK",
          data: { valid: true },
        }),
        400: errorResponse("Invalid JSON body", "Invalid request"),
        500: errorResponse("Revocation store failure", "Internal server error"),
      },
    },
  },
  "/api/auth/logout": {
    post: {
      tags: ["Authentication"],
      summary: "Log out and revoke a token",
      description: "Persists the JWT ID as revoked. Repeated logout is safe.",
      requestBody: tokenBody,
      responses: {
        200: successResponse("Logged out", {
          success: true,
          message: "Successfully logged out",
          data: null,
        }),
        400: errorResponse("Invalid JSON body", "Invalid request"),
        500: errorResponse("Revocation store failure", "Internal server error"),
      },
    },
  },
  "/api/auth/refresh": {
    post: {
      tags: ["Authentication"],
      summary: "Refresh an access token",
      description:
        "Accepts a signed token inside its refreshable window for a current active User, atomically revokes its jti, and returns a new token using the current persisted role. Revoked tokens cannot be replayed.",
      requestBody: tokenBody,
      responses: {
        200: successResponse("Token refreshed", {
          success: true,
          message: "Successfully refreshed token",
          data: { authenticated: true, token: "eyJhbGciOiJIUzI1NiJ9..." },
        }),
        401: errorResponse("Invalid, expired refresh window, revoked, replayed, inactive-user, or invalid-role token", "Unauthenticated"),
        404: errorResponse("Token subject user was not found", "User not found"),
        400: errorResponse("Invalid JSON body", "Invalid request"),
        500: errorResponse("Server failure", "Internal server error"),
      },
    },
  },
  "/api/auth/password-reset-requests": {
    post: resetRequestOperation(),
  },
  "/api/auth/password-resets": {
    post: resetConfirmOperation(),
  },
};
