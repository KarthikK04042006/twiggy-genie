import { z } from "zod";
import { CITIES, KNOWN_ALLERGENS } from "./constants.js";

export const RESTAURANT_ID_PATTERN = /^R\d{3}$/;
export const DISH_ID_PATTERN = /^D\d{4}$/;
export const OPEN_HOURS_PATTERN =
  /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

const nonBlankString = (maxLength: number) =>
  z
    .string()
    .min(1)
    .max(maxLength)
    .refine((value) => value.trim().length > 0, {
      message: "must not be blank",
    });

const ratingSchema = z
  .number()
  .min(0, "rating must be between 0 and 5")
  .max(5, "rating must be between 0 and 5")
  .refine(
    (value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9,
    { message: "rating must have at most one decimal place" },
  );

export const openHoursSchema = z
  .string()
  .regex(OPEN_HOURS_PATTERN, "open_hours must be in HH:MM-HH:MM format")
  .refine((value) => {
    const [start, end] = value.split("-");
    return start !== end;
  }, { message: "open_hours start and end must differ" });

export const restaurantDatasetSchema = z.strictObject({
  id: z.string().regex(RESTAURANT_ID_PATTERN, "restaurant id must match R001-R999"),
  name: nonBlankString(200),
  city: z.enum(CITIES, {
    error: "city must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune",
  }),
  cuisine: nonBlankString(100),
  description: nonBlankString(5000),
  lat: z.number().min(-90, "lat must be between -90 and 90").max(90, "lat must be between -90 and 90"),
  lng: z.number().min(-180, "lng must be between -180 and 180").max(180, "lng must be between -180 and 180"),
  rating: ratingSchema,
  open_hours: openHoursSchema,
  is_open: z.boolean(),
  price_band: z.number().int("price_band must be an integer").min(1, "price_band must be between 1 and 4").max(4, "price_band must be between 1 and 4"),
});

export const dishDatasetSchema = z
  .strictObject({
    id: z.string().regex(DISH_ID_PATTERN, "dish id must match D0001-D9999"),
    restaurant_id: z.string().regex(RESTAURANT_ID_PATTERN, "restaurant_id must match R001-R999"),
    name: nonBlankString(200),
    veg_type: z.enum(["veg", "egg", "nonveg"], {
      error: "veg_type must be veg, egg, or nonveg",
    }),
    jain_friendly: z.boolean(),
    spice_level: z.number().int("spice_level must be an integer").min(0, "spice_level must be between 0 and 5").max(5, "spice_level must be between 0 and 5"),
    allergens: z
      .array(z.enum(KNOWN_ALLERGENS, { error: "unknown allergen token" }))
      .max(KNOWN_ALLERGENS.length, "too many allergens")
      .refine((values) => new Set(values).size === values.length, {
        message: "allergens must not contain duplicates",
      }),
    price: z.number().int("price must be an integer number of rupees").positive("price must be positive").max(10_000_000, "price is too high"),
    prep_minutes: z.number().int("prep_minutes must be an integer").positive("prep_minutes must be positive").max(600, "prep_minutes is too high"),
    rating: ratingSchema,
  })
  .superRefine((dish, ctx) => {
    if (dish.jain_friendly && dish.veg_type !== "veg") {
      ctx.addIssue({
        code: "custom",
        path: ["jain_friendly"],
        message: "jain_friendly requires veg_type veg",
      });
    }
  });

export type RestaurantDatasetRow = z.infer<typeof restaurantDatasetSchema>;
export type DishDatasetRow = z.infer<typeof dishDatasetSchema>;
