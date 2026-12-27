import { z } from "zod";
import {
  CITIES,
  DIETS,
  MAX_BUDGET_RUPEES,
  MAX_CART_QUANTITY,
  UUID_PATTERN,
} from "./constants.js";
import {
  DISH_ID_PATTERN,
  RESTAURANT_ID_PATTERN,
} from "./dataset.js";

export const dietSchema = z.enum(DIETS, {
  error: "diet must be one of veg, jain, eggetarian, nonveg",
});

export const citySchema = z.enum(CITIES, {
  error: "city must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune",
});

export const allergenSchema = z
  .string()
  .trim()
  .min(1, "allergen must be a non-empty string")
  .max(50, "allergen is too long")
  .transform((value) => value.toLowerCase());

export const allergensSchema = z
  .array(allergenSchema)
  .max(30, "too many allergens")
  .transform((values) => Array.from(new Set(values)));

export const budgetRupeesSchema = z
  .number({
    error: "budget must be a number of rupees",
  })
  .int("budget must be an integer")
  .positive("budget must be positive")
  .max(MAX_BUDGET_RUPEES, "budget is too high");

export const latSchema = z
  .number()
  .min(-90, "latitude must be between -90 and 90")
  .max(90, "latitude must be between -90 and 90");

export const lngSchema = z
  .number()
  .min(-180, "longitude must be between -180 and 180")
  .max(180, "longitude must be between -180 and 180");

export const emailSchema = z
  .string()
  .trim()
  .min(1, "email is required")
  .max(254, "email is too long")
  .pipe(z.email())
  .transform((value) => value.toLowerCase());

export const passwordSchema = z
  .string()
  .min(8, "password must be at least 8 characters")
  .max(200, "password is too long");

const coordinatesRefinement = {
  check: (value: { lat?: number | undefined; lng?: number | undefined }) =>
    (value.lat === undefined) === (value.lng === undefined),
  options: {
    message: "lat and lng must be provided together",
    path: ["lat"],
  },
};

export const signupAddressSchema = z
  .strictObject({
    line1: z.string().trim().min(1, "line1 is required").max(200, "line1 is too long"),
    city: citySchema,
    lat: latSchema.optional(),
    lng: lngSchema.optional(),
  })
  .refine(coordinatesRefinement.check, coordinatesRefinement.options);

export const signupSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  name: z.string().trim().min(1, "name cannot be empty").max(100, "name is too long").optional(),
  diet: dietSchema,
  allergens: allergensSchema.default([]),
  address: signupAddressSchema,
  budget: budgetRupeesSchema.optional(),
});

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1, "password is required").max(200, "password is too long"),
});

export const addressUpdateSchema = z
  .strictObject({
    line1: z.string().trim().min(1, "line1 cannot be empty").max(200, "line1 is too long").optional(),
    city: citySchema.optional(),
    lat: latSchema.optional(),
    lng: lngSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "address update must include at least one field",
  })
  .refine(coordinatesRefinement.check, coordinatesRefinement.options);

export const profileUpdateSchema = z
  .strictObject({
    name: z.string().trim().min(1, "name cannot be empty").max(100, "name is too long").optional(),
    diet: dietSchema.optional(),
    allergens: allergensSchema.optional(),
    budget: budgetRupeesSchema.optional(),
    address: addressUpdateSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "profile update must include at least one field",
  });

export const evalTokenSchema = z.strictObject({
  diet: dietSchema,
  allergens: allergensSchema,
  city: citySchema,
  budget: budgetRupeesSchema.optional(),
});

export const dishIdSchema = z.string().regex(DISH_ID_PATTERN, "dish_id must match D0001-D9999");
export const restaurantIdSchema = z
  .string()
  .regex(RESTAURANT_ID_PATTERN, "restaurant_id must match R001-R999");
export const uuidSchema = z.string().regex(UUID_PATTERN, "must be a valid UUID");

export const moneyRupeesSchema = z
  .number({ error: "must be a number of rupees" })
  .finite()
  .nonnegative("must not be negative")
  .max(MAX_BUDGET_RUPEES, "amount is too high")
  .refine(
    (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
    { message: "at most two decimal places are allowed" },
  );

export const restaurantSearchSchema = z
  .strictObject({
    city: citySchema
      .optional()
      .describe("Omit to use the authenticated user's saved profile city; never guess a city."),
    cuisine: z.string().trim().min(1, "cuisine cannot be empty").max(100).optional(),
    q: z.string().trim().min(1, "q cannot be empty").max(100).optional(),
    query: z.string().trim().min(1, "query cannot be empty").max(100).optional(),
    dish_query: z
      .string()
      .trim()
      .min(1, "dish_query cannot be empty")
      .max(100)
      .optional(),
    diet_filter: dietSchema.optional(),
    veg_only: z.boolean().optional(),
    max_dish_price_rupees: moneyRupeesSchema.optional(),
    min_rating: z.number().min(0, "min_rating must be between 0 and 5").max(5, "min_rating must be between 0 and 5").optional(),
    max_eta_minutes: z.number().int("max_eta_minutes must be an integer").min(0).max(10_000).optional(),
    min_spice_level: z.number().int().min(0).max(5).optional(),
    max_spice_level: z.number().int().min(0).max(5).optional(),
    limit: z.number().int("limit must be an integer").min(1).max(20).default(10),
  })
  .refine((value) => !(value.q !== undefined && value.query !== undefined), {
    message: "provide either q or query, not both",
    path: ["query"],
  })
  .refine(
    (value) =>
      value.min_spice_level === undefined ||
      value.max_spice_level === undefined ||
      value.min_spice_level <= value.max_spice_level,
    {
      message: "min_spice_level must not exceed max_spice_level",
      path: ["min_spice_level"],
    },
  );

export const addCartItemSchema = z.strictObject({
  dish_id: dishIdSchema,
  quantity: z
    .number({ error: "quantity must be a number" })
    .int("quantity must be an integer")
    .min(1, "quantity must be between 1 and 20")
    .max(MAX_CART_QUANTITY, "quantity must be between 1 and 20"),
  mode: z.enum(["add", "set"], {
    error: "mode must be add or set",
  }).default("add"),
  replace_cart: z.boolean().default(false),
  max_total_rupees: moneyRupeesSchema.nullable().optional(),
  session_allergens: allergensSchema
    .optional()
    .describe(
      "Allergen exclusions to merge into the active cart for this session; they can only add restrictions and never relax profile guardrails.",
    ),
});

export const updateCartItemSchema = z.strictObject({
  quantity: z
    .number({ error: "quantity must be a number" })
    .int("quantity must be an integer")
    .min(1, "quantity must be between 1 and 20")
    .max(MAX_CART_QUANTITY, "quantity must be between 1 and 20"),
});

export const previewOrderSchema = z.strictObject({
  max_total_rupees: moneyRupeesSchema.nullable().optional(),
});

export const placeOrderSchema = z.strictObject({
  confirmation_id: uuidSchema,
  extra_confirmation: z.boolean().optional(),
  over_budget_acknowledged: z.boolean().optional(),
});

export const cancelOrderSchema = z.strictObject({
  reason: z.string().trim().min(1, "reason cannot be empty").max(500).optional(),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ProfileUpdateInput = z.infer<typeof profileUpdateSchema>;
export type EvalTokenInput = z.infer<typeof evalTokenSchema>;
export type RestaurantSearchInput = z.infer<typeof restaurantSearchSchema>;
export type AddCartItemInput = z.infer<typeof addCartItemSchema>;
export type UpdateCartItemInput = z.infer<typeof updateCartItemSchema>;
export type PreviewOrderInput = z.infer<typeof previewOrderSchema>;
export type PlaceOrderInput = z.infer<typeof placeOrderSchema>;
export type CancelOrderInput = z.infer<typeof cancelOrderSchema>;
