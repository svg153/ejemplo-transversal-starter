import { randomUUID } from "node:crypto"; // Generate unique JWT identifiers for refresh rotation. 
import bcrypt from "bcrypt"; // Reuse bcrypt for password hashing and verification. 
import jwt, { JsonWebTokenError, type JwtPayload } from "jsonwebtoken"; // Reuse JWT helpers for token generation and refresh validation. 
import { config } from "../config"; // Reuse the centralized JWT secret configuration. 

export const MIN_PASSWORD_LENGTH = 8; // Share the minimum password policy with later validation work. 
export const ACCESS_TOKEN_EXPIRY_SECONDS = 900; // Keep access tokens limited to the ADR-approved 15 minutes. 
export const REFRESH_TOKEN_EXPIRY_SECONDS = 604800; // Keep refresh tokens limited to the ADR-approved 7 days. 
const PASSWORD_SALT_ROUNDS = 12; // Balance bcrypt strength with local test performance. 

export type AuthTokenIdentity = { // Describe the stable user identity carried inside auth tokens. 
  userId: string; // Persist the user identifier needed by protected backend routes. 
  email: string; // Persist the user email needed by downstream auth consumers. 
  role: string; // Persist the user role expected by the existing auth middleware. 
}; // Finish the token identity contract. 

type AccessTokenPayload = AuthTokenIdentity & { // Describe the explicit payload signed into access tokens. 
  tokenType: "access"; // Mark the token as valid only for bearer-authenticated API access. 
}; // Finish the access-token payload contract. 

type RefreshTokenPayload = AuthTokenIdentity & { // Describe the explicit payload signed into refresh tokens. 
  tokenType: "refresh"; // Mark the token as valid only for refresh flows. 
}; // Finish the refresh-token payload contract. 

export type AccessTokenClaims = AccessTokenPayload & JwtPayload & { // Describe the verified access-token claims returned by the service. 
  exp: number; // Require the expiration timestamp mandated by the ADR. 
  iat: number; // Require the issued-at timestamp mandated by the ADR. 
}; // Finish the access-token claims contract. 

export type RefreshTokenClaims = RefreshTokenPayload & JwtPayload & { // Describe the verified refresh-token claims returned by the service. 
  jti: string; // Carry a unique token identifier so refresh rotation produces new values. 
  exp: number; // Require the expiration timestamp mandated by the ADR. 
  iat: number; // Require the issued-at timestamp mandated by the ADR. 
}; // Finish the refresh-token claims contract. 

export type AuthTokenClaims = AccessTokenClaims | RefreshTokenClaims; // Model the full set of token claims the service can verify. 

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

function isRefreshTokenClaims(payload: string | JwtPayload): payload is RefreshTokenClaims { // Validate the decoded payload before the service trusts it as a refresh token. 
  if (typeof payload === "string") { // Reject string payloads because the service requires structured claims. 
    return false; // Signal that the decoded payload shape is invalid. 
  } // Finish the string-payload guard. 

  return ( // Validate the minimum claim set required for refresh tokens. 
    payload.tokenType === "refresh" && // Require the explicit refresh-token marker. 
    typeof payload.userId === "string" && // Require a string user identifier in every refresh token. 
    typeof payload.email === "string" && // Require a string email in every refresh token. 
    typeof payload.role === "string" && // Require a string role in every refresh token. 
    typeof payload.jti === "string" && // Require a JWT identifier so refresh rotation remains unique. 
    typeof payload.exp === "number" && // Require the expiration timestamp mandated by the ADR. 
    typeof payload.iat === "number" // Require the issued-at timestamp mandated by the ADR. 
  ); // Finish the refresh-token claim validation. 
} // Finish the refresh-token type guard. 

export class AuthService { // Group password and token behavior inside a dedicated service slice. 
  public async hashPassword(password: string): Promise<string> { // Hash a password after enforcing the minimum password policy. 
    this.assertPasswordStrength(password); // Reject passwords that do not meet the minimum length rule. 

    return bcrypt.hash(password, PASSWORD_SALT_ROUNDS); // Return the bcrypt hash for secure persistence. 
  } // Finish the password hashing method. 

  public verifyPassword(password: string, passwordHash: string): Promise<boolean> { // Compare a plaintext password with a stored bcrypt hash. 
    return bcrypt.compare(password, passwordHash); // Delegate the constant-time comparison to bcrypt. 
  } // Finish the password verification method. 

  public generateAccessToken(identity: AuthTokenIdentity): string { // Generate the short-lived access token for authenticated API calls. 
    return this.signAccessToken(identity); // Sign the access token with the ADR-approved expiry and contract. 
  } // Finish the access-token generator. 

  public generateRefreshToken(identity: AuthTokenIdentity): string { // Generate the longer-lived refresh token for session renewal. 
    return this.signRefreshToken(identity); // Sign the refresh token with the ADR-approved expiry and contract. 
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

  private signAccessToken(identity: AuthTokenIdentity): string { // Sign an explicit access-token payload with the shared JWT configuration. 
    const payload: AccessTokenPayload = { // Build the exact access-token payload instead of signing caller-provided extras. 
      userId: identity.userId, // Persist only the verified user identifier required by bearer-authenticated routes. 
      email: identity.email, // Persist only the email required by downstream access-token consumers. 
      role: identity.role, // Persist only the role required by downstream access-token consumers. 
      tokenType: "access", // Mark the JWT as an access token for middleware enforcement. 
    }; // Finish the explicit access-token payload. 

    return jwt.sign(payload, config.jwtSecret, { // Return the signed access token. 
      algorithm: "HS256", // Match the ADR-approved JWT signing algorithm. 
      expiresIn: ACCESS_TOKEN_EXPIRY_SECONDS, // Stamp the access token with the configured lifetime in seconds. 
    }); // Finish the access-token signing call. 
  } // Finish the access-token signing helper. 

  private signRefreshToken(identity: AuthTokenIdentity): string { // Sign an explicit refresh-token payload with the shared JWT configuration. 
    const payload: RefreshTokenPayload = { // Build the exact refresh-token payload instead of signing caller-provided extras. 
      userId: identity.userId, // Persist only the verified user identifier required for refresh rotation. 
      email: identity.email, // Persist only the email required to mint the next access token without a database lookup. 
      role: identity.role, // Persist only the role required to mint the next access token without a database lookup. 
      tokenType: "refresh", // Mark the JWT as a refresh token for strict contract separation. 
    }; // Finish the explicit refresh-token payload. 

    return jwt.sign(payload, config.jwtSecret, { // Return the signed refresh token. 
      algorithm: "HS256", // Match the ADR-approved JWT signing algorithm. 
      expiresIn: REFRESH_TOKEN_EXPIRY_SECONDS, // Stamp the refresh token with the configured lifetime in seconds. 
      jwtid: randomUUID(), // Force each refresh token to be unique for safer rotation. 
    }); // Finish the refresh-token signing call. 
  } // Finish the refresh-token signing helper. 

  private verifyRefreshToken(refreshToken: string): RefreshTokenClaims { // Verify that the supplied token is a valid refresh token. 
    try { // Isolate JWT verification failures from unexpected runtime errors. 
      const decodedPayload = jwt.verify(refreshToken, config.jwtSecret, { // Verify the signature and expiration against the shared secret. 
        algorithms: ["HS256"], // Accept only the ADR-approved HMAC algorithm. 
      }); // Finish the JWT verification call. 

      if (!isRefreshTokenClaims(decodedPayload)) { // Reject tokens with the wrong shape or wrong purpose. 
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
