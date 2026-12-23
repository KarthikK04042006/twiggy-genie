import { loginSchema, signupSchema } from "@twiggy/shared";
import { Router } from "express";
import type { AppConfig } from "../config/env.js";
import type { AppDatabase } from "../db/client.js";
import { sendValidationError } from "../http/errors.js";
import { login, signup } from "../services/auth-service.js";

export function createAuthRouter(
  db: AppDatabase,
  config: AppConfig,
): Router {
  const router = Router();

  router.post("/signup", async (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const result = await signup(db, config.tokenPepper, parsed.data);
    res.status(201).json(result);
  });

  router.post("/login", async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const result = await login(db, config.tokenPepper, parsed.data);
    res.json(result);
  });

  return router;
}
