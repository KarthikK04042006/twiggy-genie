import {
  addCartItemSchema,
  dishIdSchema,
  updateCartItemSchema,
} from "@twiggy/shared";
import { Router } from "express";
import { requireAuthContext } from "../auth/middleware.js";
import { sendValidationError } from "../http/errors.js";
import {
  abandonActiveCart,
  addCartItem,
  getCartView,
  removeCartItem,
  updateCartItemQuantity,
} from "../services/cart-service.js";
import type { CommerceDeps } from "../services/commerce-context.js";

export function createCartRouter(deps: CommerceDeps): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    const auth = requireAuthContext(res);
    const result = await getCartView(deps, auth.userId);
    res.json(result);
  });

  router.post("/items", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsed = addCartItemSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const cart = await addCartItem(deps, auth.userId, parsed.data);
    res.json({ ok: true, cart });
  });

  router.patch("/items/:dishId", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsedDishId = dishIdSchema.safeParse(req.params.dishId ?? "");
    if (!parsedDishId.success) {
      sendValidationError(res, parsedDishId.error);
      return;
    }
    const parsed = updateCartItemSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const cart = await updateCartItemQuantity(
      deps,
      auth.userId,
      parsedDishId.data,
      parsed.data,
    );
    res.json({ ok: true, cart });
  });

  router.delete("/items/:dishId", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsedDishId = dishIdSchema.safeParse(req.params.dishId ?? "");
    if (!parsedDishId.success) {
      sendValidationError(res, parsedDishId.error);
      return;
    }
    const cart = await removeCartItem(deps, auth.userId, parsedDishId.data);
    res.json({ ok: true, cart });
  });

  router.delete("/", async (_req, res) => {
    const auth = requireAuthContext(res);
    const result = await abandonActiveCart(deps, auth.userId);
    res.json(result);
  });

  return router;
}
