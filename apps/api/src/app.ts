import cors from "cors"; // Enable cross-origin requests for the API.
import express from "express"; // Create the shared Express application instance.

import { errorMiddleware } from "./middleware/error.middleware"; // Register the global error handler after all routes and parsers.
import healthRouter from "./routes/health"; // Mount the health route on the shared application.
import versionRouter from "./routes/version"; // Register the version route alongside the existing health route.

const app = express(); // Build the shared Express application instance.

app.use(cors()); // Apply CORS headers before the route handlers run.
app.use(express.json()); // Parse JSON request bodies before routes and the error handler run.
app.use(healthRouter); // Mount the health route on the shared Express app.
app.use(versionRouter); // Mount the version route on the shared Express app.
app.use(errorMiddleware); // Register the global error handler last so route and parser failures are normalized.

export default app; // Export the configured Express app for tests and server startup.
