import { z } from "zod";
import {
  CITIES,
  DIETS,
  MAX_BUDGET_RUPEES,
} from "./constants.js";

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

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ProfileUpdateInput = z.infer<typeof profileUpdateSchema>;
export type EvalTokenInput = z.infer<typeof evalTokenSchema>;
