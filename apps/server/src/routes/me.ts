import { profileUpdateSchema } from "@twiggy/shared";
import { Router } from "express";
import { requireAuthContext } from "../auth/middleware.js";
import type { AppDatabase } from "../db/client.js";
import { sendValidationError } from "../http/errors.js";
import { getMeView, updateMe } from "../services/auth-service.js";

export function createMeRouter(db: AppDatabase): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    const auth = requireAuthContext(res);
    const result = await getMeView(db, auth.userId);
    res.json(result);
  });

  router.patch("/", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const result = await updateMe(db, auth.userId, parsed.data);
    res.json(result);
  });

  return router;
}
