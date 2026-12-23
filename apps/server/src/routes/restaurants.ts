import {
  restaurantIdSchema,
  restaurantSearchSchema,
} from "@twiggy/shared";
import { Router, type Request } from "express";
import { requireAuthContext } from "../auth/middleware.js";
import { sendValidationError } from "../http/errors.js";
import type { CommerceDeps } from "../services/commerce-context.js";
import {
  getMenu,
  getRestaurantSummary,
  searchRestaurants,
} from "../services/restaurant-service.js";

const NUMBER_QUERY_FIELDS = new Set([
  "max_dish_price_rupees",
  "max_dish_price",
  "min_rating",
  "max_eta_minutes",
  "min_spice_level",
  "max_spice_level",
  "limit",
]);

const BOOLEAN_QUERY_FIELDS = new Set(["veg_only"]);

function parseQueryValue(key: string, value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  if (BOOLEAN_QUERY_FIELDS.has(key)) {
    if (value === "true") return true;
    if (value === "false") return false;
    return value;
  }
  if (NUMBER_QUERY_FIELDS.has(key)) {
    const trimmed = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      return Number(trimmed);
    }
    return value;
  }
  return value;
}

function parseSearchQuery(req: Request): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, rawValue] of Object.entries(req.query)) {
    if (key === "max_dish_price") {
      result.max_dish_price_rupees = parseQueryValue(
        "max_dish_price_rupees",
        rawValue,
      );
      continue;
    }
    result[key] = parseQueryValue(key, rawValue);
  }
  return result;
}

export function createRestaurantsRouter(deps: CommerceDeps): Router {
  const router = Router();

  router.get("/", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsed = restaurantSearchSchema.safeParse(parseSearchQuery(req));
    if (!parsed.success) {
      sendValidationError(res, parsed.error);
      return;
    }
    const result = await searchRestaurants(deps, auth.userId, parsed.data);
    res.json(result);
  });

  router.get("/:id/menu", async (req, res) => {
    const auth = requireAuthContext(res);
    const parsedId = restaurantIdSchema.safeParse(req.params.id ?? "");
    if (!parsedId.success) {
      sendValidationError(res, parsedId.error);
      return;
    }
    const result = await getMenu(deps, auth.userId, parsedId.data);
    res.json(result);
  });

  router.get("/:id", async (req, res) => {
    const parsedId = restaurantIdSchema.safeParse(req.params.id ?? "");
    if (!parsedId.success) {
      sendValidationError(res, parsedId.error);
      return;
    }
    const result = await getRestaurantSummary(deps, parsedId.data);
    res.json(result);
  });

  return router;
}
