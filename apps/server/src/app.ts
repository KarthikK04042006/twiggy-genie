import express, { type Express } from "express";
import { createAuthMiddleware } from "./auth/middleware.js";
import type { AppConfig } from "./config/env.js";
import type { AppDatabase } from "./db/client.js";
import { errorHandler, sendError } from "./http/errors.js";
import { createAuthRouter } from "./routes/auth.js";
import { createEvalRouter } from "./routes/eval.js";
import { createMeRouter } from "./routes/me.js";

export interface AppDependencies {
  db: AppDatabase;
  config: AppConfig;
}

export function createApp({ db, config }: AppDependencies): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.use("/api/auth", createAuthRouter(db, config));
  app.use("/api/eval", createEvalRouter(db, config));
  app.use(
    "/api/me",
    createAuthMiddleware(db, config.tokenPepper),
    createMeRouter(db),
  );

  app.use((_req, res) => {
    sendError(res, 404, "NOT_FOUND", "Route not found");
  });
  app.use(errorHandler);

  return app;
}
