import {
  cancelOrderSchema,
  placeOrderSchema,
  previewOrderSchema,
  uuidSchema,
} from "@twiggy/shared";
import { Router } from "express";
import { requireAuthContext } from "../auth/middleware.js";
import { sendValidationError } from "../http/errors.js";
import { placeOrder, previewOrder } from "../services/checkout-service.js";
import type { CommerceDeps } from "../services/commerce-context.js";
import {
  cancelOrder,
  getOrderForUser,
  listOrders,
} from "../services/order-service.js";

export function createOrdersRouter(deps: CommerceDeps): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    const auth = requireAuthContext(res);
    const orders = await listOrders(deps, auth.userId);
    res.json({ orders });
  });

  router.post("/preview", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsed = previewOrderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const result = await previewOrder(deps, auth.userId, parsed.data);
    res.json(result);
  });

  router.post("/", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsed = placeOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const result = await placeOrder(deps, auth.userId, parsed.data);
    res.json(result);
  });

  router.get("/:id", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsedId = uuidSchema.safeParse(req.params.id ?? "");
    if (!parsedId.success) {
      sendValidationError(res, parsedId.error);
      return;
    }
    const order = await getOrderForUser(deps, auth.userId, parsedId.data);
    res.json({ order });
  });

  router.post("/:id/cancel", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsedId = uuidSchema.safeParse(req.params.id ?? "");
    if (!parsedId.success) {
      sendValidationError(res, parsedId.error);
      return;
    }
    const parsedBody = cancelOrderSchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      sendValidationError(res, parsedBody.error);
      return;
    }
    const result = await cancelOrder(
      deps,
      auth.userId,
      parsedId.data,
      parsedBody.data,
    );
    res.json(result);
  });

  return router;
}
