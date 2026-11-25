import express from "express";
import helmet from "helmet";
import hpp from "hpp";
import cors from "cors";
import { router } from "./routes/index.ts";
import { errorHandler } from "./middleware/errorHandler.ts";
import { clerkAuth } from "./middleware/auth.ts";
import { httpLogger } from "./lib/logger.ts";
import { env } from "./lib/env.ts";
import { createMcpRouter } from "./mcp/router.ts";
import { registerNotificationEventListeners } from "./services/notification.service.ts";

registerNotificationEventListeners();

const app = express();

app.use(httpLogger);

app.use(helmet());
app.use(hpp());

app.use(
  cors({
    origin: env.CLIENT_URL,
    credentials: true,
  }),
);

app.get("/api/v1/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

if (env.NODE_ENV !== "production" && env.MCP_ENABLED === "true") {
  app.use(
    createMcpRouter(
      env.MCP_RESOURCE_URL,
      env.CLERK_PUBLISHABLE_KEY,
      env.CLERK_SECRET_KEY,
      env.CLIENT_URL,
    ),
  );
}

app.use(clerkAuth);

app.use("/api/v1/webhooks", express.raw({ type: "application/json" }));

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

app.use("/api/v1", router);

app.use(errorHandler);

export default app;
