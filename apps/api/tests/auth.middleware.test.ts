import { createServer, Server } from "node:http"; // Use a real HTTP server to exercise the Express app.
import { AddressInfo } from "node:net"; // Read the ephemeral port assigned by the OS.

import jwt from "jsonwebtoken"; // Generate real JWTs for the middleware tests.

import app from "../src/app"; // Reuse the production Express app wiring in tests.
import { config } from "../src/config"; // Reuse shared runtime settings and JWT secret.
import { AuthService } from "../src/services/auth.service"; // Reuse the auth service to generate contract-correct access and refresh tokens.

const authService = new AuthService(); // Reuse a single auth service instance across the middleware suite.

describe(`JWT middleware on ${config.apiBasePath}/health/protected`, () => {
  // Keep the suite name aligned with the protected route under test.
  let server: Server; // Hold the per-test HTTP server instance.

  afterEach(async () => {
    // Close the server after each test to avoid leaking handles.
    if (!server) {
      // Skip cleanup when a test never started the server.
      return; // Nothing needs to be closed in this case.
    } // Finish the cleanup guard.

    await new Promise<void>((resolve, reject) => {
      // Wrap the callback-based close API for async tests.
      server.close((error) => {
        // Stop the temporary HTTP server.
        if (error) {
          // Fail cleanup explicitly when the server cannot close.
          reject(error); // Surface the cleanup error to Jest.
          return; // Prevent the promise from resolving after rejection.
        } // Finish the cleanup error branch.

        resolve(); // Confirm that cleanup completed successfully.
      }); // Finish the server close callback.
    }); // Finish the cleanup promise.
  }); // Finish per-test cleanup.

  async function startServer(): Promise<number> {
    // Start the real app on an ephemeral port and return that port.
    server = createServer(app); // Mount the production app in a disposable HTTP server.

    await new Promise<void>((resolve) => {
      // Wait until the server begins listening.
      server.listen(0, "127.0.0.1", () => resolve()); // Bind to localhost using a random free port.
    }); // Finish the listen promise.

    const address = server.address(); // Read the bound server address information.

    if (!address || typeof address === "string") {
      // Guard against an unexpected server address shape.
      throw new Error("Expected the server to expose a numeric port"); // Fail fast with a clear message.
    } // Finish the address guard.

    return (address as AddressInfo).port; // Return the ephemeral port used by this test server.
  } // Finish the test server helper.

  it("returns 401 when the request does not include a bearer token", async () => {
    // Verify the middleware rejects anonymous requests.
    const port = await startServer(); // Start the test server and capture its port.
    const response = await fetch(
      `http://127.0.0.1:${port}${config.apiBasePath}/health/protected`,
    ); // Call the protected route without an authorization header.

    expect(response.status).toBe(401); // Ensure the middleware rejects the request.
    await expect(response.json()).resolves.toEqual({
      error: "Unauthorized",
      reason: "missing_authorization_header",
    }); // Validate the explicit missing-header payload.
  }); // Finish the missing-token test.

  it("returns 401 when the authorization header is malformed", async () => {
    // Verify the middleware rejects malformed bearer headers explicitly.
    const port = await startServer(); // Start the test server and capture its port.
    const response = await fetch(
      `http://127.0.0.1:${port}${config.apiBasePath}/health/protected`,
      {
        // Call the protected route with a malformed authorization header.
        headers: { authorization: "Basic abc123" }, // Send a non-bearer authorization scheme.
      },
    ); // Finish the fetch call.

    expect(response.status).toBe(401); // Ensure malformed headers are rejected.
    await expect(response.json()).resolves.toEqual({
      error: "Unauthorized",
      reason: "malformed_authorization_header",
    }); // Validate the explicit malformed-header payload.
  }); // Finish the malformed-header test.

  it("returns 401 when the bearer token is expired", async () => {
    // Verify the middleware rejects expired JWTs.
    const port = await startServer(); // Start the test server and capture its port.
    const expiredToken = jwt.sign(
      // Create a real JWT that is already expired.
      { userId: "user-123", email: "sergio@example.com", role: "admin", tokenType: "access" }, // Provide the access-token claims expected by the middleware.
      config.jwtSecret, // Sign the token with the same secret used by verification.
      { expiresIn: "-1s" }, // Force the token to be expired at verification time.
    ); // Finish expired token creation.
    const response = await fetch(
      `http://127.0.0.1:${port}${config.apiBasePath}/health/protected`,
      {
        // Call the protected route with the expired bearer token.
        headers: { authorization: `Bearer ${expiredToken}` }, // Send the expired JWT in the authorization header.
      },
    ); // Finish the fetch call.

    expect(response.status).toBe(401); // Ensure expired tokens are rejected.
    await expect(response.json()).resolves.toEqual({
      error: "Unauthorized",
      reason: "invalid_token",
    }); // Validate the invalid-token payload.
  }); // Finish the expired-token test.

  it("returns 401 when the bearer token is missing the required exp and iat claims", async () => {
    // Verify the middleware enforces the ADR-required JWT timestamps.
    const port = await startServer(); // Start the test server and capture its port.
    const incompleteToken = jwt.sign(
      // Create a JWT that omits the required timestamp claims.
      { userId: "user-123", email: "sergio@example.com", role: "admin", tokenType: "access" }, // Provide only the access-token identity claims.
      config.jwtSecret, // Sign the token with the shared secret so claim validation is the failure point.
      { noTimestamp: true }, // Suppress the automatic iat claim and omit exp by not setting expiresIn.
    ); // Finish incomplete token creation.
    const response = await fetch(
      `http://127.0.0.1:${port}${config.apiBasePath}/health/protected`,
      {
        // Call the protected route with the incomplete bearer token.
        headers: { authorization: `Bearer ${incompleteToken}` }, // Send the structurally signed but incomplete JWT in the authorization header.
      },
    ); // Finish the fetch call.

    expect(response.status).toBe(401); // Ensure tokens missing required claims are rejected.
    await expect(response.json()).resolves.toEqual({
      error: "Unauthorized",
      reason: "invalid_token",
    }); // Validate the invalid-token payload for missing claims.
  }); // Finish the missing-claims test.

  it("returns 401 when a refresh token is used as a bearer token", async () => { // Verify the middleware rejects refresh tokens on bearer-authenticated routes.
    const port = await startServer(); // Start the test server and capture its port.
    const refreshToken = authService.generateRefreshToken({ // Generate a contract-correct refresh token through the service.
      userId: "user-123", // Mirror the stable user identifier used across the suite.
      email: "sergio@example.com", // Mirror the email shape used across the suite.
      role: "admin", // Mirror the admin role so tokenType is the deciding rejection factor.
    }); // Finish refresh token creation.
    const response = await fetch(
      `http://127.0.0.1:${port}${config.apiBasePath}/health/protected`,
      {
        // Call the protected route with a refresh token in the bearer slot.
        headers: { authorization: `Bearer ${refreshToken}` }, // Send the refresh JWT in the authorization header.
      },
    ); // Finish the fetch call.

    expect(response.status).toBe(401); // Ensure refresh tokens cannot satisfy the bearer-auth contract.
    await expect(response.json()).resolves.toEqual({
      error: "Unauthorized",
      reason: "invalid_token",
    }); // Validate the invalid-token payload for refresh-token misuse.
  }); // Finish the refresh-token misuse test.

  it("returns 403 when the bearer token belongs to a non-admin user", async () => {
    // Verify the protected health route adds route-level authorization on top of authentication.
    const port = await startServer(); // Start the test server and capture its port.
    const memberToken = authService.generateAccessToken({ // Create a valid access token for a non-admin caller.
      userId: "user-123", // Mirror the user identifier shape used across the suite.
      email: "sergio@example.com", // Mirror the email shape used across the suite.
      role: "member", // Provide a non-admin role to exercise the route guard.
    }); // Finish non-admin token creation.
    const response = await fetch(
      `http://127.0.0.1:${port}${config.apiBasePath}/health/protected`,
      {
        // Call the protected route with a valid but unauthorized bearer token.
        headers: { authorization: `Bearer ${memberToken}` }, // Send the non-admin JWT in the authorization header.
      },
    ); // Finish the fetch call.

    expect(response.status).toBe(403); // Ensure non-admin callers are forbidden from the protected health route.
    await expect(response.json()).resolves.toEqual({ error: "Forbidden" }); // Validate the forbidden payload.
  }); // Finish the non-admin authorization test.

  it("returns 200 and exposes req.user when the bearer token is valid for an admin user", async () => {
    // Verify the middleware accepts valid admin JWTs and injects the user payload.
    const port = await startServer(); // Start the test server and capture its port.
    const validUser = {
      userId: "user-123",
      email: "sergio@example.com",
      role: "admin",
    }; // Build the expected user payload.
    const validToken = authService.generateAccessToken(validUser); // Create a valid access token matching the ADR expectations.
    const response = await fetch(
      `http://127.0.0.1:${port}${config.apiBasePath}/health/protected`,
      {
        // Call the protected route with a valid bearer token.
        headers: { authorization: `Bearer ${validToken}` }, // Send the valid JWT in the authorization header.
      },
    ); // Finish the fetch call.

    expect(response.status).toBe(200); // Ensure valid tokens are accepted.
    await expect(response.json()).resolves.toMatchObject({
      // Validate the stable parts of the protected route response.
      status: "ok", // Expect the protected route success marker.
      user: validUser, // Expect the route to receive the injected authenticated user.
    }); // Finish the protected payload assertion.
  }); // Finish the valid-token test.
}); // Finish the auth middleware suite.
