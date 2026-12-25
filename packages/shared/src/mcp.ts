import { z } from "zod";
import {
  ORDER_STATUSES,
  VEG_TYPES,
} from "./constants.js";
import {
  addCartItemSchema,
  citySchema,
  placeOrderSchema,
  previewOrderSchema,
  restaurantIdSchema,
  restaurantSearchSchema,
  uuidSchema,
} from "./schemas.js";

export const mcpSearchRestaurantsInputSchema = restaurantSearchSchema.safeExtend({
  limit: z
    .number()
    .int("limit must be an integer")
    .min(1)
    .max(20)
    .default(5),
});
export const mcpGetMenuInputSchema = z.strictObject({
  restaurant_id: restaurantIdSchema,
  page: z.number().int("page must be an integer").min(1).max(1_000).default(1),
  page_size: z
    .number()
    .int("page_size must be an integer")
    .min(1)
    .max(25)
    .default(10),
});
export const mcpAddToCartInputSchema = addCartItemSchema;
export const mcpViewCartInputSchema = z.strictObject({});
export const mcpPreviewOrderInputSchema = previewOrderSchema;
export const mcpPlaceOrderInputSchema = placeOrderSchema;
export const mcpTrackOrderInputSchema = z.strictObject({
  order_id: uuidSchema,
});
export const mcpCancelOrderInputSchema = z.strictObject({
  order_id: uuidSchema,
});

const restaurantSummarySchema = z.object({
  restaurant_id: z.string(),
  name: z.string(),
  city: citySchema,
  cuisine: z.string(),
  rating: z.number(),
  price_band: z.number().int(),
  is_open: z.boolean(),
  open_now: z.boolean(),
  open_hours: z.string(),
});

const menuDishSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  price_rupees: z.number(),
  prep_minutes: z.number().int(),
  rating: z.number(),
  eta_minutes: z.number().int(),
  allowed: z.boolean(),
  blocked_reasons: z.array(z.string()),
  unverified_allergens: z.array(z.string()),
});

const compactMenuDishSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  price_rupees: z.number(),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  rating: z.number(),
  eta_minutes: z.number().int(),
  unverified_allergens: z.array(z.string()),
});

const compactSearchRestaurantSchema = z.object({
  restaurant_id: z.string(),
  name: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  price_band: z.number().int(),
  open_now: z.boolean(),
  open_hours: z.string(),
  eta_minutes_best: z.number().int(),
  safe_dish_count: z.number().int(),
  matching_dishes: z.array(compactMenuDishSchema),
});

export const mcpSearchRestaurantsOutputSchema = z.object({
  results: z.array(compactSearchRestaurantSchema),
  applied_filters: z.record(z.string(), z.unknown()),
  used_profile_address: z.boolean(),
});

export const mcpGetMenuOutputSchema = z.object({
  restaurant: restaurantSummarySchema,
  dishes: z.array(menuDishSchema),
  pagination: z.object({
    page: z.number().int(),
    page_size: z.number().int(),
    total_dishes: z.number().int(),
    total_pages: z.number().int(),
    has_more: z.boolean(),
  }),
});

const cartRestaurantSchema = z.object({
  restaurant_id: z.string(),
  name: z.string(),
  city: citySchema,
  cuisine: z.string(),
  is_open: z.boolean(),
  open_now: z.boolean(),
});

const cartItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number().int(),
  unit_price_rupees: z.number(),
  line_total_rupees: z.number(),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  allergens: z.array(z.string()),
  unverified_allergens: z.array(z.string()),
});

const pricingSchema = z.object({
  subtotal_rupees: z.number(),
  tax_rupees: z.number(),
  delivery_fee_rupees: z.number(),
  total_rupees: z.number(),
});

const overBudgetSchema = z.object({
  budget_rupees: z.number(),
  total_rupees: z.number(),
  difference_rupees: z.number(),
});

export const mcpCartViewSchema = z.object({
  cart_id: z.string().nullable(),
  empty: z.boolean(),
  restaurant: cartRestaurantSchema.nullable(),
  items: z.array(cartItemSchema),
  pricing: pricingSchema.nullable(),
  max_total_rupees: z.number().nullable(),
  max_total_ok: z.boolean(),
  over_budget: overBudgetSchema.nullable(),
  requires_extra_confirmation_if_placed: z.boolean(),
  warnings: z.array(z.string()),
});

export const mcpAddToCartOutputSchema = z.object({
  ok: z.literal(true),
  cart: mcpCartViewSchema,
});

export const mcpViewCartOutputSchema = mcpCartViewSchema;

export const mcpPreviewOrderOutputSchema = z.object({
  ok: z.literal(true),
  confirmation_id: z.string(),
  expires_at: z.string(),
  restaurant: cartRestaurantSchema,
  items: z.array(cartItemSchema),
  pricing: pricingSchema,
  eta_minutes: z.number().int(),
  max_total_rupees: z.number().nullable(),
  max_total_ok: z.boolean(),
  over_budget: overBudgetSchema.nullable(),
  requires_extra_confirmation: z.boolean(),
  unverified_allergens: z.array(z.string()),
  warnings: z.array(z.string()),
});

export const mcpOrderDetailSchema = z.object({
  order_id: z.string(),
  status: z.enum(ORDER_STATUSES),
  restaurant: z.object({
    restaurant_id: z.string(),
    name: z.string(),
    city: citySchema,
  }),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price_rupees: z.number(),
      line_total_rupees: z.number(),
    }),
  ),
  pricing: pricingSchema,
  address: z.object({
    line1: z.string(),
    city: z.string(),
    lat: z.number(),
    lng: z.number(),
  }),
  eta_minutes: z.number().int(),
  placed_at: z.string(),
  cancellation_reason: z.string().nullable(),
  timeline: z.object({
    placed_at: z.string(),
    accepted_at: z.string().nullable(),
    preparing_at: z.string().nullable(),
    out_for_delivery_at: z.string().nullable(),
    delivered_at: z.string().nullable(),
    cancelled_at: z.string().nullable(),
    next_transition_at: z.string().nullable(),
  }),
});

export const mcpPlaceOrderOutputSchema = z.object({
  ok: z.literal(true),
  order: mcpOrderDetailSchema,
  confirmation_consumed: z.literal(true),
});

export const mcpTrackOrderOutputSchema = mcpOrderDetailSchema;

export const mcpCancelOrderOutputSchema = z.object({
  ok: z.literal(true),
  order_id: z.string(),
  status: z.literal("CANCELLED"),
  cancelled_at: z.string(),
  already_cancelled: z.boolean(),
});

export const mcpToolErrorSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    next_step: z.string(),
    missing_acknowledgements: z.array(z.string()).optional(),
  }),
});
