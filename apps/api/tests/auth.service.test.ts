import jwt, { type Jwt } from "jsonwebtoken"; // Decode and verify the generated JWTs in unit tests.
 // Reuse the project JWT library so tests assert real runtime behavior.
import { config } from "../src/config"; // Reuse the shared JWT secret seeded by Jest setup.
import { // Import the service API and constants under test explicitly.
  ACCESS_TOKEN_EXPIRY_SECONDS, // Reuse the documented access-token lifetime in assertions.
  AuthService, // Exercise the concrete AuthService implementation directly.
  type AuthTokenClaims, // Type the decoded JWT payloads returned by verification.
  type AuthTokenIdentity, // Reuse the shared identity contract for test fixtures.
  InvalidRefreshTokenError, // Assert the specific refresh-token error behavior.
  MIN_PASSWORD_LENGTH, // Reuse the shared minimum password policy in tests.
  REFRESH_TOKEN_EXPIRY_SECONDS, // Reuse the documented refresh-token lifetime in assertions.
  WeakPasswordError, // Assert the specific password policy error behavior.
} from "../src/services/auth.service"; // Finish the AuthService imports.

const authService = new AuthService(); // Reuse a single service instance across unit tests.
const sampleIdentity: AuthTokenIdentity = { // Build a stable token payload fixture for the suite.
  userId: "user-123", // Mirror the user identifier shape used across the backend.
  email: "sergio@example.com", // Mirror a realistic application email address.
  role: "admin", // Mirror the admin role expected by the protected health route.
}; // Finish the shared identity fixture.

function decodeCompleteToken(token: string): Jwt { // Decode the full JWT so tests can inspect the header metadata.
  const decodedToken = jwt.decode(token, { complete: true }); // Decode the token without bypassing runtime serialization behavior.

  if (!decodedToken || typeof decodedToken === "string") { // Guard against unexpected decode results in the test helper.
    throw new Error("Expected a complete JWT object"); // Fail fast with a clear message when decoding is unexpected.
  } // Finish the decode guard.

  return decodedToken as Jwt; // Return the decoded JWT metadata and payload to the caller.
} // Finish the complete-token helper.

function verifyToken(token: string): AuthTokenClaims { // Verify a token with the shared test secret and return its claims.
  const decodedPayload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] }); // Verify the JWT exactly like production code does.

  if (typeof decodedPayload === "string") { // Guard against string payloads because the service always signs objects.
    throw new Error("Expected an object JWT payload"); // Fail fast when verification returns an unexpected payload shape.
  } // Finish the payload-shape guard.

  return decodedPayload as AuthTokenClaims; // Return the decoded token claims with the suite-specific type.
} // Finish the token verification helper.

describe("AuthService", () => { // Cover the password hashing and JWT issuance behavior directly.
  it("rejects passwords shorter than the configured minimum length", async () => { // Verify the service enforces the minimum password policy.
    await expect(authService.hashPassword("short")).rejects.toBeInstanceOf(WeakPasswordError); // Expect a stable password policy error for short passwords.
    await expect(authService.hashPassword("short")).rejects.toThrow(`${MIN_PASSWORD_LENGTH}`); // Ensure the error message references the configured policy.
  }); // Finish the minimum-password test.

  it("hashes passwords and verifies the original plaintext successfully", async () => { // Verify the happy-path password hashing flow.
    const password = "correct-horse-battery"; // Use a password that satisfies the service policy.
    const passwordHash = await authService.hashPassword(password); // Hash the password through the production service.

    expect(passwordHash).not.toBe(password); // Ensure the stored hash never equals the plaintext password.
    await expect(authService.comparePassword(password, passwordHash)).resolves.toBe(true); // Ensure the original password still validates against the stored hash.
  }); // Finish the password hashing test.

  it("returns false when the supplied password does not match the stored hash", async () => { // Verify the negative password comparison path.
    const passwordHash = await authService.hashPassword("correct-horse-battery"); // Generate a real bcrypt hash for the negative comparison case.

    await expect(authService.comparePassword("wrong-password", passwordHash)).resolves.toBe(false); // Ensure mismatched passwords are rejected cleanly.
  }); // Finish the password mismatch test.

  it("generates access tokens with HS256 plus the expected claims and expiry", () => { // Verify access-token generation follows the ADR contract.
    const accessToken = authService.generateAccessToken(sampleIdentity); // Issue a real access token through the service.
    const decodedToken = decodeCompleteToken(accessToken); // Decode the header metadata for algorithm assertions.
    const decodedClaims = verifyToken(accessToken); // Verify the token and capture its runtime claims.

    expect(decodedToken.header.alg).toBe("HS256"); // Ensure the service signs access tokens with the ADR-approved algorithm.
    expect(decodedClaims).toMatchObject({ ...sampleIdentity, tokenType: "access" }); // Ensure the token preserves the caller identity and token type.
    expect(typeof decodedClaims.jti).toBe("string"); // Ensure the service stamps each token with a unique JWT identifier.
    expect(decodedClaims.exp - decodedClaims.iat).toBe(ACCESS_TOKEN_EXPIRY_SECONDS); // Ensure the access-token lifetime matches the accepted 15-minute window.
  }); // Finish the access-token generation test.

  it("generates refresh tokens with HS256 plus the expected claims and expiry", () => { // Verify refresh-token generation follows the ADR contract.
    const refreshToken = authService.generateRefreshToken(sampleIdentity); // Issue a real refresh token through the service.
    const decodedToken = decodeCompleteToken(refreshToken); // Decode the header metadata for algorithm assertions.
    const decodedClaims = verifyToken(refreshToken); // Verify the token and capture its runtime claims.

    expect(decodedToken.header.alg).toBe("HS256"); // Ensure the service signs refresh tokens with the ADR-approved algorithm.
    expect(decodedClaims).toMatchObject({ ...sampleIdentity, tokenType: "refresh" }); // Ensure the token preserves the caller identity and refresh token type.
    expect(typeof decodedClaims.jti).toBe("string"); // Ensure the service stamps each refresh token with a unique JWT identifier.
    expect(decodedClaims.exp - decodedClaims.iat).toBe(REFRESH_TOKEN_EXPIRY_SECONDS); // Ensure the refresh-token lifetime matches the accepted 7-day window.
  }); // Finish the refresh-token generation test.

  it("rotates a valid refresh token into a fresh access and refresh pair", () => { // Verify the service supports the refresh flow required by the roadmap.
    const originalRefreshToken = authService.generateRefreshToken(sampleIdentity); // Issue the starting refresh token for the rotation scenario.
    const refreshedTokens = authService.refreshTokens(originalRefreshToken); // Rotate the refresh token through the production service.
    const refreshedAccessClaims = verifyToken(refreshedTokens.accessToken); // Verify the newly issued access token.
    const refreshedRefreshClaims = verifyToken(refreshedTokens.refreshToken); // Verify the newly issued refresh token.

    expect(refreshedTokens.refreshToken).not.toBe(originalRefreshToken); // Ensure refresh rotation produces a brand-new refresh token value.
    expect(refreshedAccessClaims).toMatchObject({ ...sampleIdentity, tokenType: "access" }); // Ensure the rotated access token keeps the expected identity claims.
    expect(refreshedRefreshClaims).toMatchObject({ ...sampleIdentity, tokenType: "refresh" }); // Ensure the rotated refresh token keeps the expected identity claims.
    expect(refreshedRefreshClaims.jti).not.toBe(verifyToken(originalRefreshToken).jti); // Ensure refresh rotation also rotates the JWT identifier.
  }); // Finish the refresh-token rotation test.

  it("rejects non-refresh tokens when callers attempt to rotate them", () => { // Verify callers cannot misuse an access token in the refresh flow.
    const accessToken = authService.generateAccessToken(sampleIdentity); // Issue a valid access token to simulate the misuse case.

    expect(() => authService.refreshTokens(accessToken)).toThrow(InvalidRefreshTokenError); // Ensure the service rejects access tokens in the refresh-only code path.
  }); // Finish the invalid-refresh-token test.
}); // Finish the AuthService suite.
