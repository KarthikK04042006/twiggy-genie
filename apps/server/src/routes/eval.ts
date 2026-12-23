import { evalTokenSchema } from "@twiggy/shared";
import { Router } from "express";
import type { AppConfig } from "../config/env.js";
import type { AppDatabase } from "../db/client.js";
import { sendValidationError } from "../http/errors.js";
import { createRateLimiter } from "../http/rate-limit.js";
import { createEvalUser } from "../services/auth-service.js";

export function createEvalRouter(
  db: AppDatabase,
  config: AppConfig,
): Router {
  const router = Router();
  const limiter = createRateLimiter(config.evalTokenRateLimit);

  router.post("/token", limiter, async (req, res) => {
    const parsed = evalTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const result = await createEvalUser(db, config.tokenPepper, parsed.data);
    res.status(201).json(result);
  });

  return router;
}
