import fs from "node:fs"; // Detect which candidate repository-root environment files exist at runtime.
import path from "node:path"; // Resolve the repository-root environment file explicitly.

import dotenv from "dotenv"; // Load runtime configuration from the local environment.

const resolveExistingPath = (
  relativePathCandidates: readonly string[],
): string | undefined =>
  relativePathCandidates
    .map((relativePath) => path.resolve(__dirname, relativePath)) // Resolve each candidate from the active module directory.
    .find((candidatePath) => fs.existsSync(candidatePath)); // Keep the first candidate that exists on disk.

const envPath = resolveExistingPath(["../../../.env", "../../../../.env"]); // Support repo-root `.env` lookup from both `src` and `dist/src`.

if (envPath) {
  dotenv.config({ path: envPath, quiet: true }); // Read variables from the repository-root `.env` when it exists.
}

const DEFAULT_PORT = 3000; // Keep the starter API port stable by default.
const DEFAULT_DATABASE_URL =
  "postgresql://postgres:postgres@localhost:5432/task_tracker"; // Mirror the documented local PostgreSQL connection string.
const rawPort = process.env.PORT; // Read the optional port override from the environment.
const resolvedPort = rawPort ? Number(rawPort) : DEFAULT_PORT; // Normalize the port while preserving the starter default.
const databaseUrl = process.env.DATABASE_URL?.trim() || DEFAULT_DATABASE_URL; // Provide a working default for local development and tests.
const jwtSecret = process.env.JWT_SECRET?.trim(); // Read the JWT signing secret from the environment.

if (!Number.isInteger(resolvedPort) || resolvedPort <= 0) {
  // Reject invalid ports early during startup.
  throw new Error("PORT must be a positive integer"); // Fail fast with an explicit configuration error.
} // Finish the port validation.

if (!jwtSecret) {
  // Reject missing JWT secrets before the app starts.
  throw new Error("JWT_SECRET is required"); // Fail fast with an explicit configuration error.
} // Finish the JWT secret validation.

export const config = {
  // Centralize the runtime configuration for the backend.
  host: "0.0.0.0", // Bind to all interfaces for local Docker and direct execution.
  port: resolvedPort, // Expose the validated HTTP port.
  apiBasePath: "/api", // Keep the API prefix consistent with the starter.
  database: {
    // Group database settings under one explicit namespace.
    url: databaseUrl, // Expose the PostgreSQL connection string to the data source.
    logging: process.env.NODE_ENV === "development", // Keep SQL logging available only for local development.
  }, // Finish the database configuration block.
  jwtSecret, // Expose the validated JWT secret for JWT verification.
} as const; // Export the resolved backend configuration.
