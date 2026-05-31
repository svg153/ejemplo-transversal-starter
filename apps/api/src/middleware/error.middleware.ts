import type { ErrorRequestHandler, RequestHandler } from "express"; // Import the explicit Express middleware types used by this module.
import { ZodError, type ZodIssue, type ZodTypeAny } from "zod"; // Import Zod primitives to normalize validation failures consistently.

const REDACTED_VALUE = "[REDACTED]"; // Reuse one redaction marker across logs and API responses.
const MALFORMED_JSON_ERROR_TYPE = "entity.parse.failed"; // Match the Express body-parser error code for malformed JSON payloads.
const SENSITIVE_KEYWORDS = [ // List the keywords that must never leak through messages or details.
  "password", // Redact password-related values and labels.
  "token", // Redact generic token values and labels.
  "secret", // Redact generic secret values and labels.
  "jwt", // Redact JWT-specific values and labels.
  "authorization", // Redact authorization headers and labels.
  "session", // Redact session identifiers and labels.
  "cookie", // Redact cookie values and labels.
  "jwtSecret", // Redact explicitly named JWT secret fields.
  "DATABASE_URL", // Redact explicit database URL fields.
]; // Finish the sensitive keyword list.
const SENSITIVE_KEY_NAME_PATTERN = `[A-Za-z0-9_]*(?:${SENSITIVE_KEYWORDS.join("|")})[A-Za-z0-9_]*`; // Match full key names that contain a sensitive keyword fragment.
const SENSITIVE_ASSIGNMENT_PATTERN = new RegExp( // Redact simple key=value or key:value string fragments before broader replacements.
  `\\b(${SENSITIVE_KEY_NAME_PATTERN})\\b\\s*[:=]\\s*("[^"]*"|'[^']*'|[^,\\s;]+)`, // Match supported secret-like assignments, including compound key names.
  "giu", // Apply the replacement globally and case-insensitively.
); // Finish the assignment redaction regex.
const SENSITIVE_WORD_PATTERN = new RegExp( // Redact standalone sensitive words that still appear in strings.
  `\\b(${SENSITIVE_KEY_NAME_PATTERN})\\b`, // Match any configured sensitive keyword or compound key name as a whole word.
  "giu", // Apply the replacement globally and case-insensitively.
); // Finish the word redaction regex.
const BEARER_TOKEN_PATTERN = /Bearer\s+[^,\s;]+/giu; // Redact bearer tokens embedded in free-form strings.
const CONNECTION_STRING_PATTERN = /\b(?:postgres|postgresql|mysql|mongodb|redis):\/\/[^,\s;]+/giu; // Redact common connection strings that can surface via errors.

export type SanitizedValue = // Model the JSON-safe values that can be returned after recursive redaction.
  | string // Allow sanitized string values.
  | number // Allow numeric values to pass through unchanged.
  | boolean // Allow boolean values to pass through unchanged.
  | null // Allow null values to pass through unchanged.
  | SanitizedValue[] // Allow arrays of sanitized values.
  | { [key: string]: SanitizedValue }; // Allow nested objects of sanitized values.

export interface ErrorResponse { // Describe the normalized error payload returned by the API.
  error: string; // Surface a stable error identifier for clients.
  message: string; // Surface a human-readable error summary for clients.
  status: number; // Surface the HTTP status code inside the payload.
  timestamp: string; // Surface the server-side timestamp for traceability.
  details?: SanitizedValue; // Optionally surface sanitized structured details for actionable client errors.
} // Finish the error response contract.

interface AppErrorOptions { // Model the supported options when creating a known application error.
  error?: string; // Allow callers to override the stable error identifier.
  details?: unknown; // Allow callers to include structured details that will be sanitized later.
} // Finish the application error options contract.

interface ErrorLikeRecord extends Record<string, unknown> { // Model unknown thrown values that may still carry HTTP metadata.
  status?: unknown; // Allow a thrown object to carry an explicit status code.
  statusCode?: unknown; // Allow compatibility with statusCode-based error objects.
  details?: unknown; // Allow compatibility with arbitrary structured error details.
  type?: unknown; // Allow compatibility with body-parser error metadata.
} // Finish the error-like record contract.

interface ValidationIssueDetails { // Describe the field-level issue payload returned for validation errors.
  path: string; // Surface the failing request path for the issue.
  message: string; // Surface the issue message after sanitization.
  code: string; // Surface the stable Zod issue code after sanitization.
} // Finish the validation issue contract.

export class AppError extends Error { // Provide a small typed error for preserving known application status codes.
  readonly status: number; // Persist the HTTP status code for the handler.
  readonly error: string; // Persist the stable error identifier for the handler.
  readonly details?: unknown; // Persist optional structured details for the handler.

  constructor(status: number, message: string, options: AppErrorOptions = {}) { // Create a new normalized application error.
    super(message); // Initialize the native error state with the provided message.

    this.status = status; // Store the explicit HTTP status for downstream handling.
    this.error = options.error ?? "ApplicationError"; // Default the public error identifier when none is supplied.
    this.details = options.details; // Preserve any structured details for later sanitization.
    this.name = this.error; // Keep the native error name aligned with the public identifier.
  } // Finish the application error constructor.
} // Finish the application error class.

export function validateRequestBody(schema: ZodTypeAny): RequestHandler { // Create reusable request-body validation middleware backed by Zod.
  return (request, _response, next) => { // Validate the incoming JSON body before the route handler runs.
    const validationResult = schema.safeParse(request.body); // Validate the request body without throwing.

    if (!validationResult.success) { // Branch when the payload fails schema validation.
      next( // Forward a normalized validation error into the global handler.
        new AppError(400, "Request validation failed.", { // Preserve the bad-request response contract required by issue #5.
          error: "ValidationError", // Use a stable error identifier for clients.
          details: validationResult.error.issues.map(formatValidationIssue), // Surface sanitized field-level issues for clients.
        }), // Finish constructing the validation error.
      ); // Finish forwarding the validation error.
      return; // Stop route execution after the validation failure.
    } // Finish the validation failure branch.

    request.body = validationResult.data as typeof request.body; // Replace the body with the parsed and typed payload.
    next(); // Continue to the next middleware when validation succeeds.
  }; // Finish the request validation middleware.
} // Finish the request validation factory.

export const errorMiddleware: ErrorRequestHandler = (error, request, response, next) => { // Normalize every backend error into one JSON format.
  if (response.headersSent) { // Defer to Express when an upstream handler already started the response.
    next(error); // Avoid a second write that would otherwise trigger ERR_HTTP_HEADERS_SENT.
    return; // Stop once the error has been handed back to Express.
  } // Finish the headers-sent guard.

  const status = getErrorStatus(error); // Resolve the most appropriate HTTP status code for the failure.
  const errorLabel = getErrorLabel(error, status); // Resolve the stable public error identifier.
  const message = getPublicMessage(error, status); // Resolve the sanitized public error summary.
  const logDetails = getLogDetails(error); // Resolve any sanitized structured details that can safely appear in logs.
  const responseDetails = getResponseDetails(error, status); // Resolve any sanitized structured details that are safe to expose to clients.
  const timestamp = new Date().toISOString(); // Stamp the failure with a traceable server-side timestamp.
  const path = sanitizeLoggedPath(request.originalUrl || request.url); // Sanitize query-string secrets before emitting request metadata into logs.
  const logPayload = logDetails === undefined // Build the structured log payload with optional sanitized details.
    ? { timestamp, status, error: errorLabel, message, method: request.method, path } // Keep the base trace fields when no details exist.
    : { timestamp, status, error: errorLabel, message, method: request.method, path, details: logDetails }; // Include sanitized details when they exist.
  const payload: ErrorResponse = responseDetails === undefined // Build the minimal or detailed payload shape consistently.
    ? { error: errorLabel, message, status, timestamp } // Return the base error fields when no details exist.
    : { error: errorLabel, message, status, timestamp, details: responseDetails }; // Return the base fields plus sanitized details when available.

  console.error(`[api-error] ${JSON.stringify(logPayload)}`); // Emit a timestamped sanitized error log for observability.

  response.status(status).json(payload); // Return the normalized JSON error response to the client.
}; // Finish the global error middleware.

function formatValidationIssue(issue: ZodIssue): ValidationIssueDetails { // Convert a Zod issue into a stable field-level response shape.
  return { // Return the normalized issue fields.
    path: formatValidationPath(issue.path), // Surface the failing field path without destroying legitimate field names like password.
    message: sanitizeString(issue.message), // Surface the sanitized issue message.
    code: sanitizeString(issue.code), // Surface the sanitized Zod issue code.
  }; // Finish the normalized issue payload.
} // Finish the validation issue formatter.

function getErrorStatus(error: unknown): number { // Resolve the HTTP status code for any thrown value.
  if (error instanceof AppError) { // Honor known application errors first.
    return error.status; // Preserve the explicitly provided application status code.
  } // Finish the application error branch.

  if (error instanceof ZodError) { // Treat raw Zod errors as validation failures.
    return 400; // Return the Bad Request status for validation errors.
  } // Finish the Zod error branch.

  if (isMalformedJsonError(error)) { // Treat malformed JSON parser failures as bad requests.
    return 400; // Return the Bad Request status for malformed JSON.
  } // Finish the malformed JSON branch.

  if (isErrorLikeRecord(error) && isStatusCode(error.status)) { // Honor explicit status values on generic error-like objects.
    return error.status; // Preserve the thrown object's explicit status code.
  } // Finish the generic status branch.

  if (isErrorLikeRecord(error) && isStatusCode(error.statusCode)) { // Honor explicit statusCode values on generic error-like objects.
    return error.statusCode; // Preserve the thrown object's explicit statusCode.
  } // Finish the generic statusCode branch.

  return 500; // Default every other failure to an internal server error.
} // Finish the status resolver.

function getErrorLabel(error: unknown, status: number): string { // Resolve the stable error identifier exposed to clients.
  if (status >= 500) { // Hide internal error identifiers from every server-error response, including AppError instances.
    return "InternalServerError"; // Use a stable internal error identifier for all 5xx failures.
  } // Finish the internal error label branch.

  if (error instanceof AppError) { // Respect explicit application error identifiers first.
    return sanitizeString(error.error); // Return the sanitized application error identifier.
  } // Finish the application error label branch.

  if (error instanceof ZodError) { // Normalize raw Zod errors.
    return "ValidationError"; // Use a stable validation error identifier.
  } // Finish the Zod label branch.

  if (isMalformedJsonError(error)) { // Normalize malformed JSON errors.
    return "BadRequestError"; // Use a stable bad-request identifier for parser failures.
  } // Finish the malformed JSON label branch.

  if (error instanceof Error && error.name.trim() !== "" && error.name !== "Error") { // Reuse explicit non-generic names for known non-500 errors.
    return sanitizeString(error.name); // Return the sanitized native error name.
  } // Finish the native error-name branch.

  switch (status) { // Map common 4xx codes to stable identifiers when no better name exists.
    case 400: // Handle generic bad requests.
      return "BadRequestError"; // Use a stable bad-request identifier.
    case 401: // Handle unauthorized requests.
      return "UnauthorizedError"; // Use a stable unauthorized identifier.
    case 403: // Handle forbidden requests.
      return "ForbiddenError"; // Use a stable forbidden identifier.
    case 404: // Handle not-found requests.
      return "NotFoundError"; // Use a stable not-found identifier.
    case 409: // Handle conflict requests.
      return "ConflictError"; // Use a stable conflict identifier.
    case 422: // Handle unprocessable requests.
      return "ValidationError"; // Use a stable validation identifier.
    default: // Handle every other known non-500 error.
      return "ApplicationError"; // Fall back to the generic application error identifier.
  } // Finish the status-to-label mapping.
} // Finish the error label resolver.

function getPublicMessage(error: unknown, status: number): string { // Resolve the sanitized human-readable message exposed to clients.
  if (status >= 500) { // Hide internal failure messages from every server-error response, including AppError instances.
    return "Internal server error."; // Use a generic public message for all 5xx failures.
  } // Finish the internal error message branch.

  if (error instanceof AppError) { // Respect explicit application error messages first.
    return sanitizeString(error.message); // Return the sanitized application error message.
  } // Finish the application error message branch.

  if (error instanceof ZodError) { // Normalize raw Zod validation failures.
    return "Request validation failed."; // Use a stable public message for schema validation failures.
  } // Finish the Zod message branch.

  if (isMalformedJsonError(error)) { // Normalize malformed JSON parser failures.
    return "Malformed JSON request body."; // Use a stable public message for parse failures.
  } // Finish the malformed JSON message branch.

  if (error instanceof Error && error.message.trim() !== "") { // Reuse explicit messages for known non-500 errors.
    return sanitizeString(error.message); // Return the sanitized native error message.
  } // Finish the native error-message branch.

  return "Request failed."; // Fall back to a generic message when nothing better exists.
} // Finish the public message resolver.

function getLogDetails(error: unknown): SanitizedValue | undefined { // Resolve sanitized structured details for log output.
  if (error instanceof AppError && error.details !== undefined) { // Respect structured details provided by known application errors.
    return sanitizeUnknown(error.details); // Sanitize the application error details recursively.
  } // Finish the application error details branch.

  if (error instanceof ZodError) { // Expose field-level issues for raw Zod errors.
    return sanitizeUnknown(error.issues.map(formatValidationIssue)); // Convert and sanitize the Zod issues for the client.
  } // Finish the Zod details branch.

  if (isErrorLikeRecord(error) && error.details !== undefined) { // Respect structured details on generic error-like objects.
    return sanitizeUnknown(error.details); // Sanitize the generic error details recursively.
  } // Finish the generic details branch.

  return undefined; // Omit details when none are available.
} // Finish the log-details resolver.

function getResponseDetails(error: unknown, status: number): SanitizedValue | undefined { // Resolve sanitized structured details that are safe to expose to clients.
  if (status >= 500) { // Hide all structured details for unexpected and internal server failures.
    return undefined; // Keep 5xx responses generic even when upstream libraries attach diagnostics.
  } // Finish the internal-details guard.

  return getLogDetails(error); // Reuse the sanitized detail shape for actionable client-error responses.
} // Finish the response-details resolver.

function sanitizeUnknown(value: unknown, seen: WeakSet<object> = new WeakSet<object>()): SanitizedValue { // Recursively sanitize unknown values into JSON-safe data.
  if (value === null) { // Preserve null values without modification.
    return null; // Return null as-is.
  } // Finish the null branch.

  if (typeof value === "string") { // Sanitize every string value recursively.
    return sanitizeString(value); // Return the sanitized string.
  } // Finish the string branch.

  if (typeof value === "number" || typeof value === "boolean") { // Preserve primitive scalar values without modification.
    return value; // Return the primitive value unchanged.
  } // Finish the scalar primitive branch.

  if (Array.isArray(value)) { // Recursively sanitize every array entry.
    return value.map((entry) => sanitizeUnknown(entry, seen)); // Return the sanitized array.
  } // Finish the array branch.

  if (value instanceof Error) { // Normalize nested Error objects into plain data before sanitizing them.
    return sanitizeUnknown({ name: value.name, message: value.message }, seen); // Sanitize the nested error name and message only.
  } // Finish the nested-error branch.

  if (typeof value === "object") { // Recursively sanitize every object entry.
    if (seen.has(value)) { // Stop recursion when a circular reference appears.
      return "[Circular]"; // Return a stable placeholder for circular references.
    } // Finish the circular-reference guard.

    seen.add(value); // Record the object before descending into it.

    const sanitizedObject: { [key: string]: SanitizedValue } = {}; // Accumulate a fully sanitized plain-object copy.

    for (const [key, nestedValue] of Object.entries(value as Record<string, unknown>)) { // Sanitize each key-value pair recursively.
      const sanitizedKey = isSensitiveKey(key) ? REDACTED_VALUE : sanitizeString(key); // Redact sensitive keys before exposing them.
      sanitizedObject[sanitizedKey] = isSensitiveKey(key) // Decide whether to redact the entire value or recurse into it.
        ? REDACTED_VALUE // Replace values under sensitive keys with the redaction marker.
        : key === "path" && typeof nestedValue === "string" // Preserve validation-path semantics without over-redacting field names like password.
          ? sanitizePathValue(nestedValue) // Sanitize only true secret fragments inside path strings.
        : sanitizeUnknown(nestedValue, seen); // Otherwise recurse into the nested value.
    } // Finish the object sanitization loop.

    return sanitizedObject; // Return the sanitized plain object.
  } // Finish the object branch.

  return sanitizeString(String(value)); // Stringify and sanitize every remaining unsupported value type.
} // Finish the recursive sanitizer.

function sanitizeString(value: string): string { // Redact sensitive fragments from a free-form string.
  return value // Start with the original string and chain deterministic redactions.
    .replace(BEARER_TOKEN_PATTERN, "Bearer [REDACTED]") // Remove raw bearer token values.
    .replace(CONNECTION_STRING_PATTERN, REDACTED_VALUE) // Remove raw connection string values.
    .replace(SENSITIVE_ASSIGNMENT_PATTERN, (_match, key: string) => `${key}=[REDACTED]`) // Remove assignment-style secret values while preserving context.
    .replace(SENSITIVE_WORD_PATTERN, REDACTED_VALUE); // Remove any remaining sensitive keywords from the string.
} // Finish the string sanitizer.

function formatValidationPath(path: readonly (string | number)[]): string { // Format Zod issue paths without over-redacting legitimate field names.
  if (path.length === 0) { // Fall back to the request body root when Zod reports no concrete path.
    return "body"; // Return the body root label for top-level validation issues.
  } // Finish the empty-path branch.

  return path.map((segment) => sanitizePathSegment(String(segment))).join("."); // Preserve field names while still redacting secret-like path fragments.
} // Finish the validation-path formatter.

function sanitizePathSegment(value: string): string { // Redact actual secret payload fragments from path segments without hiding field names.
  return value // Start with the raw segment so legitimate names like password remain visible.
    .replace(BEARER_TOKEN_PATTERN, "Bearer [REDACTED]") // Remove raw bearer token fragments if a path segment ever contains one.
    .replace(CONNECTION_STRING_PATTERN, REDACTED_VALUE) // Remove embedded connection strings from dynamic path segments.
    .replace(SENSITIVE_ASSIGNMENT_PATTERN, (_match, key: string) => `${key}=[REDACTED]`); // Redact assignment-style values while preserving the key context.
} // Finish the path-segment sanitizer.

function sanitizePathValue(value: string): string { // Sanitize full dotted validation paths without hiding sensitive-looking field names.
  return value.split(".").map((segment) => sanitizePathSegment(segment)).join("."); // Preserve each path segment while redacting embedded secret fragments only.
} // Finish the path-value sanitizer.

function sanitizeLoggedPath(value: string): string { // Sanitize secret-bearing query-string values before logging request metadata.
  const [pathname, query = ""] = value.split("?", 2); // Separate the path from the raw query string while preserving relative URLs.

  if (query === "") { // Return early when the URL has no query string to sanitize.
    return pathname; // Keep the original path untouched in the no-query case.
  } // Finish the no-query branch.

  const sanitizedQuery = new URLSearchParams(); // Rebuild the query string with redacted sensitive values.

  for (const [key, queryValue] of new URLSearchParams(query).entries()) { // Visit each query parameter in order.
    sanitizedQuery.append(key, isSensitiveKey(key) ? REDACTED_VALUE : sanitizePathSegment(queryValue)); // Fully redact sensitive parameters while lightly sanitizing the rest.
  } // Finish the query-parameter sanitization loop.

  const normalizedQuery = sanitizedQuery.toString(); // Serialize the sanitized query string back into URL form.

  return normalizedQuery === "" ? pathname : `${pathname}?${normalizedQuery}`; // Return the sanitized URL while preserving traceable non-secret parameters.
} // Finish the logged-path sanitizer.

function isMalformedJsonError(error: unknown): boolean { // Detect malformed JSON parser failures raised by Express.
  return error instanceof SyntaxError // Ensure the error is a syntax error first.
    && isErrorLikeRecord(error) // Ensure the error exposes body-parser metadata.
    && error.type === MALFORMED_JSON_ERROR_TYPE // Match the body-parser parse failure marker.
    && isStatusCode(error.status) // Ensure the parser failure carries a valid status code.
    && error.status === 400; // Match the expected bad-request status specifically.
} // Finish the malformed JSON detector.

function isErrorLikeRecord(value: unknown): value is ErrorLikeRecord { // Narrow unknown thrown values to plain records with optional metadata.
  return typeof value === "object" && value !== null; // Accept only non-null object values.
} // Finish the error-like record guard.

function isStatusCode(value: unknown): value is number { // Narrow unknown values to supported HTTP status codes.
  return typeof value === "number" // Ensure the value is numeric.
    && Number.isInteger(value) // Ensure the value is an integer.
    && value >= 400 // Ensure the value is within the error status range.
    && value <= 599; // Ensure the value does not exceed the HTTP error status range.
} // Finish the status-code guard.

function isSensitiveKey(key: string): boolean { // Detect whether an object key should be fully redacted.
  return SENSITIVE_KEYWORDS.some((keyword) => key.toLowerCase().includes(keyword.toLowerCase())); // Match sensitive keyword fragments inside compound key names case-insensitively.
} // Finish the sensitive-key guard.
