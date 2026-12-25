import express, { type Express, type Request } from "express";
import {
  createAuthMiddleware,
  requireAuthContext,
} from "./auth/middleware.js";
import type { AppConfig } from "./config/env.js";
import type { AppDatabase } from "./db/client.js";
import { createClock, type Clock } from "./domain/clock.js";
import { errorHandler, sendError } from "./http/errors.js";
import {
  createTwiggyMcpNodeHandler,
  type McpRequestAuth,
} from "./mcp/server.js";
import { createAuthRouter } from "./routes/auth.js";
import { createCartRouter } from "./routes/cart.js";
import { createEvalRouter } from "./routes/eval.js";
import { createMeRouter } from "./routes/me.js";
import { createOrdersRouter } from "./routes/orders.js";
import { createRestaurantsRouter } from "./routes/restaurants.js";

type McpRequest = Request & { auth?: McpRequestAuth };

export interface AppDependencies {
  db: AppDatabase;
  config: AppConfig;
  clock?: Clock;
}

export function createApp({ db, config, clock }: AppDependencies): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  const resolvedClock = clock ?? createClock(config.appNow);
  const commerceDeps = { db, config, clock: resolvedClock };
  const authMiddleware = createAuthMiddleware(db, config.tokenPepper);
  const mcpHandler = createTwiggyMcpNodeHandler(commerceDeps);

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.all("/mcp", authMiddleware, async (req, res) => {
    const auth = requireAuthContext(res);
    (req as McpRequest).auth = {
      token: auth.tokenId,
      clientId: auth.tokenId,
      scopes: [auth.tokenKind],
      extra: {
        userId: auth.userId,
        tokenId: auth.tokenId,
        tokenKind: auth.tokenKind,
      },
    };
    await mcpHandler(req, res, req.body);
  });

  app.use("/api/auth", createAuthRouter(db, config));
  app.use("/api/eval", createEvalRouter(db, config));
  app.use("/api/me", authMiddleware, createMeRouter(db));
  app.use(
    "/api/restaurants",
    authMiddleware,
    createRestaurantsRouter(commerceDeps),
  );
  app.use("/api/cart", authMiddleware, createCartRouter(commerceDeps));
  app.use("/api/orders", authMiddleware, createOrdersRouter(commerceDeps));

  app.use((_req, res) => {
    sendError(res, 404, "NOT_FOUND", "Route not found");
  });
  app.use(errorHandler);

  return app;
}
