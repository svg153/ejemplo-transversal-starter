import { Router } from "express"; // Build a tiny router for the API health endpoint.

import { config } from "../config"; // Reuse the shared runtime configuration.
import { requireAuth, requireRole } from "../middleware/auth.middleware"; // Reuse the auth middleware for the protected health route.
import { getDatabaseHealthStatus } from "../services/database-health"; // Keep the route thin by delegating the DB probe.

type HealthResponse = {
  // Define the stable health-check payload explicitly.
  status: "ok" | "error"; // Surface whether the API is fully healthy.
  database: "connected" | "disconnected"; // Surface the live database connection status.
}; // Finish the health response contract.

const healthRouter = Router(); // Create the router instance.

healthRouter.get(`${config.apiBasePath}/health`, async (_request, response) => {
  // Expose the health endpoint under the API base path.
  const database = await getDatabaseHealthStatus(); // Probe the database connection when the route is called.
  const payload: HealthResponse = {
    // Build the stable response payload from the probe result.
    status: database === "connected" ? "ok" : "error", // Mark the API unhealthy when the database is unavailable.
    database, // Return the database status explicitly for diagnostics.
  }; // Finish the health response payload.

  response.status(payload.status === "ok" ? 200 : 503).json(payload); // Return an HTTP status that matches the runtime health state.
}); // Finish the health route handler.

healthRouter.get(
  `${config.apiBasePath}/health/protected`,
  requireAuth,
  requireRole("admin"),
  (request, response) => {
    // Add a minimal protected route to validate auth and authorization wiring incrementally.
    if (!request.user) {
      // Guard the route contract defensively even though auth middleware should always populate the user.
      response
        .status(500)
        .json({ error: "Authenticated user context is unavailable" }); // Fail explicitly if the auth context is unexpectedly missing.
      return; // Stop the handler after the defensive error response.
    } // Finish the defensive user-context guard.

    response.status(200).json({
      // Return a minimal protected payload that confirms both auth and route-level authorization.
      status: "ok", // Confirm the protected route is accessible.
      user: {
        // Return only the stable non-sensitive claims needed by tests and clients.
        userId: request.user.userId, // Surface the authenticated user identifier.
        email: request.user.email, // Surface the authenticated user email.
        role: request.user.role, // Surface the authenticated user role that passed the route guard.
      }, // Finish the protected user payload.
    }); // Finish the protected route response.
  },
); // Finish the protected health route.

export default healthRouter; // Export the router for app wiring.
