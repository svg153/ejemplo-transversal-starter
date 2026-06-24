import { createServer, type Server } from "node:http"; // Use a real HTTP server so middleware behavior matches production routing.
import { type AddressInfo } from "node:net"; // Read the random port assigned by the operating system.

import express from "express"; // Build isolated Express apps for focused middleware tests.
import type { Express } from "express"; // Type the test app helper explicitly.
import { z } from "zod"; // Build validation schemas that exercise the reusable Zod middleware.

import { AppError, errorMiddleware, validateRequestBody } from "../src/middleware/error.middleware"; // Exercise the new middleware exports directly.

describe("error middleware", () => { // Cover the global error handler and validation middleware behavior.
  let server: Server | undefined; // Hold the per-test HTTP server instance for cleanup.
  let consoleErrorSpy: jest.SpyInstance<void, [message?: unknown, ...optionalParams: unknown[]]>; // Capture error logs so tests can assert sanitization.

  beforeEach(() => { // Reset the shared log spy before every test.
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined); // Silence and capture error logging during the test.
  }); // Finish the log-spy setup.

  afterEach(async () => { // Restore spies and stop the temporary HTTP server after each test.
    consoleErrorSpy.mockRestore(); // Restore the real console error implementation.

    if (!server) { // Skip shutdown when the test never started a server.
      return; // Nothing to clean up in this branch.
    } // Finish the server existence guard.

    const activeServer = server; // Capture the active server after the guard so TypeScript can narrow it safely.

    await new Promise<void>((resolve, reject) => { // Wrap the callback-based server shutdown in a promise.
      activeServer.close((error) => { // Stop the temporary HTTP server.
        if (error) { // Fail loudly when cleanup breaks.
          reject(error); // Surface the shutdown failure to Jest.
          return; // Prevent resolve from running after reject.
        } // Finish the shutdown error branch.

        resolve(); // Signal that the server stopped cleanly.
      }); // Finish the server close callback.
    }); // Finish the shutdown promise.

    server = undefined; // Reset the server reference for the next test.
  }); // Finish the shared cleanup.

  async function startServer(testApp: Express): Promise<number> { // Start a dedicated Express app and return its random port.
    server = createServer(testApp); // Boot the Express app in a real HTTP server.

    await new Promise<void>((resolve) => { // Wait for the server to bind a free localhost port.
      server?.listen(0, "127.0.0.1", () => resolve()); // Bind the server to an ephemeral port.
    }); // Finish the listen promise.

    const address = server.address(); // Read the bound address information.

    if (!address || typeof address === "string") { // Guard against unexpected address shapes.
      throw new Error("Expected the test server to expose a numeric port"); // Fail fast with a clear test error.
    } // Finish the address guard.

    return (address as AddressInfo).port; // Return the bound port so the test can call the app over HTTP.
  } // Finish the server helper.

  function createTestApp(): Express { // Build an isolated Express app that exercises the middleware without touching real routes.
    const testApp = express(); // Create a fresh Express app for the current test.

    testApp.use(express.json()); // Parse JSON bodies so malformed payloads reach the error handler.
    testApp.get("/known-error", (_request, _response, next) => { // Expose a route that forwards a known application error.
      next(new AppError(404, "Resource not found.", { error: "NotFoundError" })); // Forward a known 404 error into the handler.
    }); // Finish the known-error route.
    testApp.get("/secret-error", (_request, _response, next) => { // Expose a route that forwards nested secret-bearing details.
      next( // Forward a bad-request error whose message and details require redaction.
        new AppError(400, "accessToken=top-secret-token", { // Include a compound secret-bearing message that must be sanitized.
          error: "BadRequestError", // Preserve the explicit 400-class error identifier.
          details: { // Build nested details that exercise recursive redaction.
            accessToken: "token-value-123", // Include a top-level compound secret-like value.
            refreshToken: "refresh-token-456", // Include a sibling compound secret-like value.
            nested: { // Add a nested object to verify recursive sanitization.
              jwtSecret: "super-secret-value", // Include a nested secret field.
              DATABASE_URL: "postgresql://postgres:unsafe@localhost:5432/tasks", // Include a nested connection string.
              sessionToken: "session-token-789", // Include another compound secret field deeper in the payload.
            }, // Finish the nested secret object.
            message: "refreshToken=abc123", // Include a free-form string with a compound inline secret assignment.
          }, // Finish the redaction test details.
        }), // Finish constructing the bad-request error.
      ); // Finish forwarding the bad-request error.
    }); // Finish the secret-error route.
    testApp.get("/unexpected-error", (_request, _response, next) => { // Expose a route that triggers an unhandled exception.
      next(new Error("token=super-secret-value")); // Forward an unexpected error containing a secret-like fragment.
    }); // Finish the unexpected-error route.
    testApp.get("/query-secret-error", (_request, _response, next) => { // Expose a route that verifies logged request paths sanitize secret query parameters.
      next(new AppError(400, "Query string secrets should be redacted.", { error: "BadRequestError" })); // Forward a known client error so the log payload captures the request URL.
    }); // Finish the query-secret-error route.
    testApp.get("/generic-5xx-error", (_request, _response, next) => { // Expose a route that forwards a generic 5xx error-like object with diagnostic details.
      next({ status: 503, details: { accessToken: "token-value-123", hint: "safe-diagnostic" } }); // Forward a non-Error object that should stay generic to clients.
    }); // Finish the generic-5xx-error route.
    testApp.get("/app-error-5xx", (_request, _response, next) => { // Expose a route that forwards an AppError with a 5xx status code.
      next( // Forward the 5xx AppError into the global middleware.
        new AppError(503, "Replica sync timeout.", { // Include a custom internal message that must stay off the client response.
          error: "ReplicaTimeoutError", // Include a custom internal error label that must stay off the client response.
          details: { hint: "safe-diagnostic", accessToken: "token-value-123" }, // Keep safe diagnostics for logs while redacting secret-bearing values.
        }), // Finish constructing the 5xx AppError.
      ); // Finish forwarding the 5xx AppError.
    }); // Finish the app-error-5xx route.
    testApp.post( // Expose a route that uses the reusable body validation middleware.
      "/validated", // Mount the validation test route.
      validateRequestBody( // Validate the request body before the route runs.
        z.object({ // Define a minimal schema with field-level failures.
          email: z.string().email(), // Require a valid email field.
          count: z.number().int().positive(), // Require a positive integer field.
        }), // Finish the validation schema.
      ), // Finish the validation middleware registration.
      (request, response) => { // Return the parsed payload when validation succeeds.
        response.status(200).json({ ok: true, body: request.body }); // Echo the validated body for the success case.
      }, // Finish the validated route handler.
    ); // Finish the validated route registration.
    testApp.post( // Expose a route that validates password-like field paths without over-redacting them.
      "/validated-password", // Mount the password-focused validation test route.
      validateRequestBody( // Validate the password payload before the route runs.
        z.object({ // Define the minimal password schema needed for the regression test.
          password: z.string().min(8), // Require a longer password so short values trigger a validation issue.
        }), // Finish the password-focused validation schema.
      ), // Finish the password validation middleware registration.
      (_request, response) => { // Return a simple success payload when validation passes unexpectedly.
        response.status(200).json({ ok: true }); // Keep the happy-path response minimal for the focused regression route.
      }, // Finish the password validation route handler.
    ); // Finish the password validation route registration.
    testApp.use(errorMiddleware); // Register the global error handler last, like the real app does.

    return testApp; // Return the fully configured test app.
  } // Finish the test-app factory.

  it("preserves explicit status codes for known application errors", async () => { // Verify that known application errors keep their status codes and shape.
    const port = await startServer(createTestApp()); // Start the isolated middleware test app.
    const response = await fetch(`http://127.0.0.1:${port}/known-error`); // Call the known-error route over HTTP.
    const payload = (await response.json()) as { [key: string]: unknown }; // Parse the JSON response for assertions.

    expect(response.status).toBe(404); // Ensure the explicit application status code is preserved.
    expect(payload).toMatchObject({ // Verify the normalized response envelope.
      error: "NotFoundError", // Expect the stable application error identifier.
      message: "Resource not found.", // Expect the explicit public application message.
      status: 404, // Expect the status inside the JSON payload.
    }); // Finish the normalized payload assertion.
    expect(typeof payload.timestamp).toBe("string"); // Ensure the response includes a traceable timestamp.
  }); // Finish the known-application-error test.

  it("redacts nested secrets from responses", async () => { // Verify that recursive redaction removes secrets from messages and details.
    const port = await startServer(createTestApp()); // Start the isolated middleware test app.
    const response = await fetch(`http://127.0.0.1:${port}/secret-error`); // Call the route that returns nested secret-bearing details.
    const responseText = await response.text(); // Capture the raw response body so secret strings can be excluded directly.
    const payload = JSON.parse(responseText) as { [key: string]: unknown }; // Parse the normalized JSON payload.
    const loggedOutput = consoleErrorSpy.mock.calls.map((call) => call.join(" ")).join("\n"); // Flatten the captured console output for assertions.

    expect(response.status).toBe(400); // Ensure the known bad-request status code is preserved.
    expect(responseText).not.toContain("top-secret-token"); // Ensure the secret bearer token never reaches the response.
    expect(responseText).not.toContain("token-value-123"); // Ensure top-level secret values are redacted recursively.
    expect(responseText).not.toContain("refresh-token-456"); // Ensure sibling compound secret values are redacted recursively.
    expect(responseText).not.toContain("super-secret-value"); // Ensure nested secret values are redacted recursively.
    expect(responseText).not.toContain("session-token-789"); // Ensure nested compound secret values are redacted recursively.
    expect(responseText).not.toContain("postgresql://"); // Ensure connection strings are redacted recursively.
    expect(loggedOutput).not.toContain("top-secret-token"); // Ensure the log output does not leak compound secret values from messages.
    expect(loggedOutput).not.toContain("token-value-123"); // Ensure the log output does not leak compound secret values from details.
    expect(loggedOutput).not.toContain("refresh-token-456"); // Ensure sibling compound secret values stay redacted in logs too.
    expect(payload).toMatchObject({ // Verify the normalized payload still exposes the stable envelope.
      error: "BadRequestError", // Expect the stable bad-request error identifier.
      status: 400, // Expect the status inside the payload.
    }); // Finish the normalized envelope assertion.
    expect(payload.message).toContain("[REDACTED]"); // Ensure the public message remains sanitized instead of leaking raw secret content.
    expect(payload).toHaveProperty("details"); // Ensure sanitized details are still returned for actionable 4xx errors.
  }); // Finish the secret-redaction response test.

  it("returns a generic 500 response and sanitized traceable log for unhandled exceptions", async () => { // Verify that unexpected errors become generic 500 responses with safe logging.
    const port = await startServer(createTestApp()); // Start the isolated middleware test app.
    const response = await fetch(`http://127.0.0.1:${port}/unexpected-error`); // Call the route that triggers an unhandled exception.
    const responseText = await response.text(); // Capture the raw response body so secret strings can be excluded directly.
    const payload = JSON.parse(responseText) as { [key: string]: unknown }; // Parse the normalized JSON payload.
    const loggedOutput = consoleErrorSpy.mock.calls.map((call) => call.join(" ")).join("\n"); // Flatten the captured console output for assertions.

    expect(response.status).toBe(500); // Ensure unexpected exceptions default to an internal server error.
    expect(payload).toEqual({ // Verify the exact normalized 500 payload shape.
      error: "InternalServerError", // Expect the stable internal error identifier.
      message: "Internal server error.", // Expect the generic public message for unexpected failures.
      status: 500, // Expect the status inside the JSON payload.
      timestamp: expect.any(String), // Expect a traceable timestamp in the payload.
    }); // Finish the 500 payload assertion.
    expect(responseText).not.toContain("super-secret-value"); // Ensure the unexpected error message never leaks to the client.
    expect(loggedOutput).toContain("[api-error]"); // Ensure the failure produced a structured error log entry.
    expect(loggedOutput).toContain("\"path\":\"/unexpected-error\""); // Ensure the log is traceable back to the failing route.
    expect(loggedOutput).toContain("\"status\":500"); // Ensure the log includes the resolved status code.
    expect(loggedOutput).not.toContain("super-secret-value"); // Ensure the log output does not leak raw secret fragments.
  }); // Finish the unhandled-exception test.

  it("forces 5xx AppError responses to use the generic internal envelope", async () => { // Verify AppError instances with 5xx statuses stay generic to clients.
    const port = await startServer(createTestApp()); // Start the isolated middleware test app.
    const response = await fetch(`http://127.0.0.1:${port}/app-error-5xx`); // Call the route that throws a 5xx AppError.
    const responseText = await response.text(); // Capture the raw response body so custom internals can be excluded directly.
    const payload = JSON.parse(responseText) as { [key: string]: unknown }; // Parse the normalized JSON payload for assertions.
    const loggedOutput = consoleErrorSpy.mock.calls.map((call) => call.join(" ")).join("\n"); // Flatten the captured console output for assertions.

    expect(response.status).toBe(503); // Ensure the explicit AppError 5xx status code is preserved.
    expect(payload).toEqual({ // Verify the response uses the generic internal error envelope.
      error: "InternalServerError", // Expect the stable internal error identifier for 5xx AppError failures.
      message: "Internal server error.", // Expect the generic public message for internal failures.
      status: 503, // Expect the status inside the JSON payload.
      timestamp: expect.any(String), // Expect a traceable timestamp in the payload.
    }); // Finish the 5xx AppError payload assertion.
    expect(responseText).not.toContain("ReplicaTimeoutError"); // Ensure the custom AppError label never reaches the client response.
    expect(responseText).not.toContain("Replica sync timeout."); // Ensure the custom AppError message never reaches the client response.
    expect(responseText).not.toContain("safe-diagnostic"); // Ensure internal diagnostic details stay off the client response.
    expect(loggedOutput).toContain("safe-diagnostic"); // Ensure sanitized AppError diagnostics still reach the server logs.
    expect(loggedOutput).not.toContain("token-value-123"); // Ensure secret-bearing AppError detail values remain redacted in logs.
  }); // Finish the 5xx AppError regression test.

  it("keeps password validation paths usable while still redacting secrets", async () => { // Verify password-like field names remain actionable in validation details.
    const port = await startServer(createTestApp()); // Start the isolated middleware test app.
    const response = await fetch(`http://127.0.0.1:${port}/validated-password`, { // Send an invalid password payload to the focused validation route.
      method: "POST", // Use POST so the validation middleware receives a request body.
      headers: { "Content-Type": "application/json" }, // Mark the payload as JSON so the body parser runs first.
      body: JSON.stringify({ password: "short" }), // Send a short password value that fails the minimum-length rule.
    }); // Finish the invalid password validation request.
    const payload = (await response.json()) as { [key: string]: unknown }; // Parse the normalized JSON payload for assertions.
    const details = payload.details as Array<{ [key: string]: unknown }>; // Narrow the field-level details for focused assertions.
    const responseText = JSON.stringify(payload); // Serialize the payload so raw secret values can be excluded directly.

    expect(response.status).toBe(400); // Ensure password validation failures still use the current issue-5 validation status.
    expect(details).toEqual( // Verify the password issue keeps its actionable field path.
      expect.arrayContaining([ // Assert the response contains the expected password issue entry.
        expect.objectContaining({ path: "password", code: "too_small" }), // Expect the password field path to remain intact for clients.
      ]), // Finish the expected password issue assertion.
    ); // Finish the password issue details assertion.
    expect(responseText).not.toContain("\"path\":\"[REDACTED]\""); // Ensure the field path itself is no longer redacted away.
    expect(responseText).not.toContain("short"); // Ensure the submitted password value never appears in the response payload.
  }); // Finish the password-path regression test.

  it("handles malformed JSON payloads safely", async () => { // Verify that malformed JSON produces a normalized bad-request response.
    const port = await startServer(createTestApp()); // Start the isolated middleware test app.
    const response = await fetch(`http://127.0.0.1:${port}/validated`, { // Send a malformed JSON request to the validated route.
      method: "POST", // Use POST so the JSON parser reads the request body.
      headers: { "Content-Type": "application/json" }, // Mark the payload as JSON for the parser.
      body: "{\"email\":", // Send invalid JSON to trigger the parser failure branch.
    }); // Finish the malformed JSON request.
    const payload = (await response.json()) as { [key: string]: unknown }; // Parse the normalized JSON response for assertions.

    expect(response.status).toBe(400); // Ensure malformed JSON is reported as a bad request.
    expect(payload).toEqual({ // Verify the exact normalized malformed-JSON payload shape.
      error: "BadRequestError", // Expect the stable bad-request identifier for parser failures.
      message: "Malformed JSON request body.", // Expect the stable parser failure message.
      status: 400, // Expect the status inside the JSON payload.
      timestamp: expect.any(String), // Expect a traceable timestamp in the payload.
    }); // Finish the malformed JSON payload assertion.
  }); // Finish the malformed-JSON test.

  it("sanitizes secret query-string values in error logs", async () => { // Verify logged request metadata redacts secret-bearing query parameters.
    const port = await startServer(createTestApp()); // Start the isolated middleware test app.
    const response = await fetch(`http://127.0.0.1:${port}/query-secret-error?accessToken=plain-secret&refreshToken=other-secret&page=2`); // Call the route with secret-bearing query parameters.
    const loggedOutput = consoleErrorSpy.mock.calls.map((call) => call.join(" ")).join("\n"); // Flatten the captured console output for assertions.

    expect(response.status).toBe(400); // Ensure the known client error status is still preserved.
    expect(loggedOutput).toContain("\"path\":\"/query-secret-error?accessToken=%5BREDACTED%5D&refreshToken=%5BREDACTED%5D&page=2\""); // Ensure sensitive query values are redacted while safe parameters remain traceable.
    expect(loggedOutput).not.toContain("plain-secret"); // Ensure the raw access token never reaches the log output.
    expect(loggedOutput).not.toContain("other-secret"); // Ensure the raw refresh token never reaches the log output.
  }); // Finish the query-string sanitization test.

  it("returns field-level issues when request validation fails", async () => { // Verify that the reusable Zod middleware returns 400 validation details.
    const port = await startServer(createTestApp()); // Start the isolated middleware test app.
    const response = await fetch(`http://127.0.0.1:${port}/validated`, { // Send an invalid payload to the validated route.
      method: "POST", // Use POST so the validation middleware receives a request body.
      headers: { "Content-Type": "application/json" }, // Mark the payload as JSON so it is parsed first.
      body: JSON.stringify({ email: "not-an-email", count: 0 }), // Send data that violates both schema fields.
    }); // Finish the invalid validation request.
    const payload = (await response.json()) as { [key: string]: unknown }; // Parse the normalized JSON payload for assertions.
    const details = payload.details as Array<{ [key: string]: unknown }>; // Narrow the field-level details for focused assertions.

    expect(response.status).toBe(400); // Ensure validation failures return the bad-request status required by issue #5.
    expect(payload).toMatchObject({ // Verify the standard validation response envelope.
      error: "ValidationError", // Expect the stable validation error identifier.
      message: "Request validation failed.", // Expect the stable validation failure message.
      status: 400, // Expect the status inside the JSON payload.
    }); // Finish the validation response envelope assertion.
    expect(Array.isArray(details)).toBe(true); // Ensure field-level issues are returned as an array.
    expect(details).toEqual( // Verify both field-level issue entries are preserved.
      expect.arrayContaining([ // Assert the response contains both expected field-level issues.
        expect.objectContaining({ path: "email", code: "invalid_string" }), // Expect the invalid email issue to be surfaced.
        expect.objectContaining({ path: "count", code: "too_small" }), // Expect the non-positive count issue to be surfaced.
      ]), // Finish the expected field-level issues.
    ); // Finish the field-level details assertion.
  }); // Finish the validation-failure test.

  it("hides details for generic 5xx error-like objects while keeping logs sanitized", async () => { // Verify internal diagnostic details do not leak to clients for generic 5xx failures.
    const port = await startServer(createTestApp()); // Start the isolated middleware test app.
    const response = await fetch(`http://127.0.0.1:${port}/generic-5xx-error`); // Call the route that throws a generic 5xx error-like object.
    const responseText = await response.text(); // Capture the raw response body so leaked diagnostics can be excluded directly.
    const payload = JSON.parse(responseText) as { [key: string]: unknown }; // Parse the normalized JSON payload for assertions.
    const loggedOutput = consoleErrorSpy.mock.calls.map((call) => call.join(" ")).join("\n"); // Flatten the captured console output for assertions.

    expect(response.status).toBe(503); // Ensure the explicit generic 5xx status code is preserved.
    expect(payload).toEqual({ // Verify the response stays generic even when the thrown object carries details.
      error: "InternalServerError", // Expect the stable internal error identifier for generic 5xx failures.
      message: "Internal server error.", // Expect the generic public message for internal failures.
      status: 503, // Expect the status inside the payload.
      timestamp: expect.any(String), // Expect a traceable timestamp in the payload.
    }); // Finish the generic 5xx payload assertion.
    expect(responseText).not.toContain("safe-diagnostic"); // Ensure diagnostic detail fields never reach the client response.
    expect(responseText).not.toContain("token-value-123"); // Ensure secret-bearing diagnostic detail values never reach the client response.
    expect(loggedOutput).toContain("safe-diagnostic"); // Ensure sanitized diagnostic details still reach the server logs for traceability.
    expect(loggedOutput).not.toContain("token-value-123"); // Ensure the server logs still redact secret-bearing diagnostic values.
  }); // Finish the generic-5xx detail-hiding test.

  it("defers to Express when headers were already sent", () => { // Verify the middleware avoids a second write after a partial response starts.
    const error = new AppError(500, "Write already started.", { error: "StreamWriteError" }); // Create a representative internal server error for the delegation path.
    const request = { // Build the minimal request shape the middleware reads.
      method: "GET", // Preserve the HTTP method field used by the logger path.
      originalUrl: "/partial-response?accessToken=plain-secret", // Include a secret-bearing URL to prove the middleware exits before logging.
      url: "/partial-response?accessToken=plain-secret", // Mirror the URL fallback used by the middleware.
    } as Parameters<typeof errorMiddleware>[1]; // Narrow the request mock to the middleware parameter type.
    const statusSpy = jest.fn(); // Track whether the middleware tries to set a status on an already-started response.
    const jsonSpy = jest.fn(); // Track whether the middleware tries to emit a second JSON payload.
    const response = { headersSent: true, status: statusSpy, json: jsonSpy } as unknown as Parameters<typeof errorMiddleware>[2]; // Build the minimal response mock needed for the headers-sent branch.
    const next = jest.fn(); // Capture delegation back into Express for the partial-response path.

    errorMiddleware(error, request, response, next); // Invoke the middleware directly so the headers-sent guard can be asserted in isolation.

    expect(statusSpy).not.toHaveBeenCalled(); // Ensure the middleware does not attempt to write another status code.
    expect(jsonSpy).not.toHaveBeenCalled(); // Ensure the middleware does not attempt to write another JSON body.
    expect(consoleErrorSpy).not.toHaveBeenCalled(); // Ensure the middleware exits before emitting a duplicate log entry.
    expect(next).toHaveBeenCalledWith(error); // Ensure Express receives the original error for its built-in headers-sent handling.
  }); // Finish the headers-sent regression test.
}); // Finish the error middleware test suite.
