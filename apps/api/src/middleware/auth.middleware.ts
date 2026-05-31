import type { NextFunction, Request, Response } from "express"; // Import the Express types used by the middleware.
import jwt, {
  JsonWebTokenError,
  TokenExpiredError,
  type JwtPayload,
} from "jsonwebtoken"; // Reuse the installed JWT library for token verification.

import { config } from "../config"; // Reuse the centralized runtime configuration.

export type AuthenticatedUser = JwtPayload & {
  // Describe the authenticated user data exposed to routes.
  userId: string; // Require a stable user identifier in the JWT payload.
  email: string; // Require the user email in the JWT payload.
  role: string; // Require the user role in the JWT payload.
  tokenType: "access"; // Require the token to satisfy the access-token contract only.
  exp: number; // Require the token expiration timestamp mandated by the ADR.
  iat: number; // Require the token issued-at timestamp mandated by the ADR.
}; // Finish the authenticated user contract.

type UnauthorizedReason =
  | "invalid_token"
  | "malformed_authorization_header"
  | "missing_authorization_header"; // Enumerate the safe auth failure reasons we expose to clients.

type BearerTokenResult = // Model bearer-token extraction as an explicit success-or-failure result.
  | { ok: true; token: string } // Return the normalized token when the header is valid.
  | {
      ok: false;
      reason: Extract<
        UnauthorizedReason,
        "malformed_authorization_header" | "missing_authorization_header"
      >;
    }; // Return a safe reason when the header is absent or malformed.

declare module "express-serve-static-core" {
  // Augment Express request typing with the authenticated user.
  interface Request {
    // Extend the shared request interface used across routes.
    user?: AuthenticatedUser; // Store the verified user payload on the request object.
  } // Finish the request augmentation.
} // Finish the module augmentation.

function getBearerToken(request: Request): BearerTokenResult {
  // Extract the bearer token from the authorization header.
  const authorizationHeader = request.header("authorization"); // Read the authorization header case-insensitively.

  if (!authorizationHeader) {
    // Reject requests that omit the authorization header.
    return { ok: false, reason: "missing_authorization_header" }; // Signal the missing header explicitly to the caller.
  } // Finish the missing-header guard.

  const headerParts = authorizationHeader.trim().split(/\s+/u); // Normalize whitespace before validating the bearer header structure.

  if (
    headerParts.length !== 2 ||
    !/^Bearer$/iu.test(headerParts[0]) ||
    headerParts[1].length === 0
  ) {
    // Reject malformed authorization headers without leaking parser details.
    return { ok: false, reason: "malformed_authorization_header" }; // Signal that the bearer header is present but invalid.
  } // Finish the malformed-header guard.

  return { ok: true, token: headerParts[1] }; // Return the extracted bearer token.
} // Finish the bearer token extractor.

function isAuthenticatedUser(
  payload: string | JwtPayload,
): payload is AuthenticatedUser {
  // Validate the decoded payload shape before exposing it to routes.
  if (typeof payload === "string") {
    // Reject string payloads because routes expect a structured object.
    return false; // Signal that the payload shape is invalid.
  } // Finish the string-payload guard.

  return (
    // Validate the minimum claims required by the starter routes.
    typeof payload.userId === "string" && // Ensure the payload carries a string user identifier.
    typeof payload.email === "string" && // Ensure the payload carries a string email.
    typeof payload.role === "string" && // Ensure the payload carries a string role.
    payload.tokenType === "access" && // Ensure the payload is explicitly an access token instead of a refresh token.
    typeof payload.exp === "number" && // Ensure the payload carries a numeric expiration timestamp.
    typeof payload.iat === "number" // Ensure the payload carries a numeric issued-at timestamp.
  ); // Finish the payload shape validation.
} // Finish the authenticated user type guard.

function sendUnauthorizedResponse(
  response: Response,
  reason: UnauthorizedReason,
): void {
  // Centralize the stable unauthorized payload shape.
  response.status(401).json({ error: "Unauthorized", reason }); // Return a safe machine-readable auth failure response.
} // Finish the unauthorized-response helper.

export function requireRole(...allowedRoles: readonly string[]) {
  // Build a small route-level role guard for protected operational endpoints.
  return (request: Request, response: Response, next: NextFunction): void => {
    // Return the Express middleware that enforces the allowed roles.
    if (!request.user || !allowedRoles.includes(request.user.role)) {
      // Reject requests whose authenticated role is not allowed on the route.
      response.status(403).json({ error: "Forbidden" }); // Return a stable forbidden response without leaking authorization policy details.
      return; // Stop the middleware pipeline after the 403 response.
    } // Finish the forbidden-role guard.

    next(); // Continue when the authenticated user is allowed on the route.
  }; // Finish the role-guard middleware.
} // Finish the role-guard factory.

export function requireAuth(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  // Verify JWTs and expose the authenticated user to protected routes.
  const tokenResult = getBearerToken(request); // Extract the bearer token from the incoming request.

  if (!tokenResult.ok) {
    // Reject requests that do not include a valid bearer token.
    sendUnauthorizedResponse(response, tokenResult.reason); // Return the explicit unauthorized response for missing or malformed headers.
    return; // Stop the middleware pipeline after the 401 response.
  } // Finish the missing-token guard.

  try {
    // Isolate JWT verification failures in a dedicated error branch.
    const decodedPayload = jwt.verify(tokenResult.token, config.jwtSecret, { algorithms: ["HS256"] }); // Verify the token signature, algorithm, and expiration using the shared secret.

    if (!isAuthenticatedUser(decodedPayload)) {
      // Reject tokens that do not contain the required claims.
      sendUnauthorizedResponse(response, "invalid_token"); // Return a stable unauthorized response for invalid payload claims.
      return; // Stop the middleware pipeline after the 401 response.
    } // Finish the payload-shape guard.

    request.user = decodedPayload; // Expose the verified JWT payload to downstream route handlers.
    next(); // Continue to the protected route handler.
  } catch (error: unknown) {
    // Handle verification failures explicitly and safely.
    if (
      error instanceof TokenExpiredError ||
      error instanceof JsonWebTokenError
    ) {
      // Collapse known JWT failures into a single unauthorized response.
      sendUnauthorizedResponse(response, "invalid_token"); // Avoid leaking token validation details to clients.
      return; // Stop the middleware pipeline after the 401 response.
    } // Finish the known-JWT-error guard.

    next(error); // Delegate unexpected failures to Express error handling.
  } // Finish JWT verification handling.
} // Finish the auth middleware implementation.
