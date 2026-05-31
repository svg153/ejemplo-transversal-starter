import { randomUUID } from "node:crypto"; // Generate unique JWT identifiers for refresh rotation.
 // Separate the Node.js crypto dependency from the auth helpers for clarity.
import bcrypt from "bcrypt"; // Reuse bcrypt for password hashing and verification.
import jwt, { JsonWebTokenError, type JwtPayload } from "jsonwebtoken"; // Reuse JWT helpers for token generation and refresh validation.
 // Keep the auth service aligned with the existing JWT library used by middleware.
import { config } from "../config"; // Reuse the centralized JWT secret configuration.
 // Keep token signing aligned with the backend runtime configuration.

export const MIN_PASSWORD_LENGTH = 8; // Share the minimum password policy with later validation work.
export const ACCESS_TOKEN_EXPIRY_SECONDS = 900; // Keep access tokens limited to the ADR-approved 15 minutes.
export const REFRESH_TOKEN_EXPIRY_SECONDS = 604800; // Keep refresh tokens limited to the ADR-approved 7 days.
const PASSWORD_SALT_ROUNDS = 12; // Balance bcrypt strength with local test performance.

type TokenType = "access" | "refresh"; // Distinguish access tokens from refresh tokens safely.

export type AuthTokenIdentity = { // Describe the stable user identity carried inside auth tokens.
  userId: string; // Persist the user identifier needed by protected backend routes.
  email: string; // Persist the user email needed by downstream auth consumers.
  role: string; // Persist the user role expected by the existing auth middleware.
}; // Finish the token identity contract.

export type AuthTokenClaims = AuthTokenIdentity & JwtPayload & { // Describe the verified JWT payload shape returned by the service.
  tokenType: TokenType; // Track whether the token is for access or refresh flows.
  jti: string; // Carry a unique token identifier so refresh rotation produces new values.
  exp: number; // Require the expiration timestamp mandated by the ADR.
  iat: number; // Require the issued-at timestamp mandated by the ADR.
}; // Finish the token claims contract.

export type AuthTokens = { // Describe the token pair returned after login or refresh.
  accessToken: string; // Return the short-lived access token for authenticated API calls.
  refreshToken: string; // Return the longer-lived refresh token for session renewal.
}; // Finish the token pair contract.

export class WeakPasswordError extends Error { // Expose a stable error for password policy failures.
  constructor(minPasswordLength: number) { // Accept the configured minimum password length for the error message.
    super(`Password must be at least ${minPasswordLength} characters long`); // Explain the password policy failure clearly.
    this.name = "WeakPasswordError"; // Preserve a stable error name for future callers and tests.
  } // Finish the weak-password error constructor.
} // Export the password policy error.

export class InvalidRefreshTokenError extends Error { // Expose a stable error for invalid refresh attempts.
  constructor() { // Create the refresh-token error without additional runtime inputs.
    super("Refresh token is invalid or expired"); // Return a safe authentication error message.
    this.name = "InvalidRefreshTokenError"; // Preserve a stable error name for future callers and tests.
  } // Finish the invalid-refresh-token error constructor.
} // Export the refresh-token error.

function isTokenType(value: unknown): value is TokenType { // Narrow untrusted payload values to valid token types.
  return value === "access" || value === "refresh"; // Accept only the two supported token kinds.
} // Finish the token-type type guard.

function isAuthTokenClaims(payload: string | JwtPayload): payload is AuthTokenClaims { // Validate the decoded payload before the service trusts it.
  if (typeof payload === "string") { // Reject string payloads because the service requires structured claims.
    return false; // Signal that the decoded payload shape is invalid.
  } // Finish the string-payload guard.

  return ( // Validate the minimum claim set shared by access and refresh tokens.
    typeof payload.userId === "string" && // Require a string user identifier in every token.
    typeof payload.email === "string" && // Require a string email in every token.
    typeof payload.role === "string" && // Require a string role in every token.
    isTokenType(payload.tokenType) && // Require an explicit token type for access versus refresh flows.
    typeof payload.jti === "string" && // Require a JWT identifier so refresh rotation remains unique.
    typeof payload.exp === "number" && // Require the expiration timestamp mandated by the ADR.
    typeof payload.iat === "number" // Require the issued-at timestamp mandated by the ADR.
  ); // Finish the shared token claim validation.
} // Finish the JWT payload type guard.

export class AuthService { // Group password and token behavior inside a dedicated service slice.
  public async hashPassword(password: string): Promise<string> { // Hash a password after enforcing the minimum password policy.
    this.assertPasswordStrength(password); // Reject passwords that do not meet the minimum length rule.

    return bcrypt.hash(password, PASSWORD_SALT_ROUNDS); // Return the bcrypt hash for secure persistence.
  } // Finish the password hashing method.

  public comparePassword(password: string, passwordHash: string): Promise<boolean> { // Compare a plaintext password with a stored bcrypt hash.
    return bcrypt.compare(password, passwordHash); // Delegate the constant-time comparison to bcrypt.
  } // Finish the password comparison method.

  public generateAccessToken(identity: AuthTokenIdentity): string { // Generate the short-lived access token for authenticated API calls.
    return this.signToken(identity, "access", ACCESS_TOKEN_EXPIRY_SECONDS); // Sign the access token with the ADR-approved expiry.
  } // Finish the access-token generator.

  public generateRefreshToken(identity: AuthTokenIdentity): string { // Generate the longer-lived refresh token for session renewal.
    return this.signToken(identity, "refresh", REFRESH_TOKEN_EXPIRY_SECONDS); // Sign the refresh token with the ADR-approved expiry.
  } // Finish the refresh-token generator.

  public issueTokens(identity: AuthTokenIdentity): AuthTokens { // Issue a full token pair for login or registration flows.
    return { // Return both token variants together for convenience.
      accessToken: this.generateAccessToken(identity), // Issue the access token for protected API calls.
      refreshToken: this.generateRefreshToken(identity), // Issue the refresh token for future renewal.
    }; // Finish the token-pair response.
  } // Finish the token-pair generator.

  public refreshTokens(refreshToken: string): AuthTokens { // Validate a refresh token and rotate it into a brand-new token pair.
    const refreshClaims = this.verifyRefreshToken(refreshToken); // Decode and validate the supplied refresh token first.

    return this.issueTokens({ // Preserve the stable user identity while rotating the tokens.
      userId: refreshClaims.userId, // Reuse the verified user identifier from the refresh token.
      email: refreshClaims.email, // Reuse the verified email from the refresh token.
      role: refreshClaims.role, // Reuse the verified role from the refresh token.
    }); // Finish the rotated token issuance.
  } // Finish the refresh-token rotation method.

  private assertPasswordStrength(password: string): void { // Enforce the minimum password policy inside the service layer.
    if (password.length < MIN_PASSWORD_LENGTH) { // Reject passwords shorter than the accepted minimum.
      throw new WeakPasswordError(MIN_PASSWORD_LENGTH); // Surface a stable password policy error to the caller.
    } // Finish the password-length guard.
  } // Finish the password policy helper.

  private signToken(identity: AuthTokenIdentity, tokenType: TokenType, expiresInSeconds: number): string { // Sign a token with the shared JWT configuration.
    return jwt.sign( // Return the signed JWT with explicit token-type metadata.
      { ...identity, tokenType }, // Carry the stable caller identity plus the token purpose.
      config.jwtSecret, // Sign the token with the shared backend JWT secret.
      {
        algorithm: "HS256" as const, // Match the ADR-approved JWT signing algorithm.
        expiresIn: expiresInSeconds, // Stamp the token with the configured lifetime in seconds.
        jwtid: randomUUID(), // Force each issued token to be unique for safer refresh rotation.
      }, // Finish the inline JWT signing options.
    ); // Finish the token-signing call.
  } // Finish the token-signing helper.

  private verifyRefreshToken(refreshToken: string): AuthTokenClaims { // Verify that the supplied token is a valid refresh token.
    try { // Isolate JWT verification failures from unexpected runtime errors.
      const decodedPayload = jwt.verify(refreshToken, config.jwtSecret, { // Verify the signature and expiration against the shared secret.
        algorithms: ["HS256"], // Accept only the ADR-approved HMAC algorithm.
      }); // Finish the JWT verification call.

      if (!isAuthTokenClaims(decodedPayload) || decodedPayload.tokenType !== "refresh") { // Reject tokens with the wrong shape or wrong purpose.
        throw new InvalidRefreshTokenError(); // Surface a stable auth error for invalid refresh attempts.
      } // Finish the refresh-token claim guard.

      return decodedPayload; // Return the verified refresh-token payload to the caller.
    } catch (error: unknown) { // Normalize JWT library failures into a stable auth error.
      if (error instanceof InvalidRefreshTokenError || error instanceof JsonWebTokenError) { // Collapse refresh validation failures into one explicit error type.
        throw new InvalidRefreshTokenError(); // Hide JWT internals behind a stable refresh-token error.
      } // Finish the JWT failure normalization.

      throw error; // Re-throw unexpected runtime failures unchanged.
    } // Finish the refresh-token verification branch.
  } // Finish the refresh-token verifier.
} // Export the auth service implementation.

export const authService = new AuthService(); // Export the shared auth service instance for future route wiring.
