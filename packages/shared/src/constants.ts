export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;
export type City = (typeof CITIES)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const KNOWN_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export interface CityCoordinates {
  lat: number;
  lng: number;
}

export const CITY_DEFAULTS: Record<City, CityCoordinates> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871 },
  Mumbai: { lat: 19.05897, lng: 72.87822 },
  Delhi: { lat: 28.62248, lng: 77.21457 },
  Hyderabad: { lat: 17.38923, lng: 78.48036 },
  Chennai: { lat: 13.06893, lng: 80.27467 },
  Pune: { lat: 18.51159, lng: 73.87447 },
};

export const DEFAULT_BUDGET_RUPEES = 500;
export const MAX_BUDGET_RUPEES = 10_000_000;

export const TRAVEL_SPEED_KMH = 20;
export const MAX_CART_QUANTITY = 20;
export const EXTRA_CONFIRMATION_THRESHOLD_PAISE = 200_000;

export const CART_STATUSES = ["ACTIVE", "CHECKED_OUT", "ABANDONED"] as const;
export type CartStatus = (typeof CART_STATUSES)[number];

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const FORWARD_ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface UntrackedAllergenMatcher {
  nameIncludes: readonly string[];
  cuisines: readonly string[];
}

export const UNTRACKED_ALLERGEN_MATCHERS: Record<
  string,
  UntrackedAllergenMatcher
> = {
  fish: {
    nameIncludes: ["fish"],
    cuisines: ["Seafood"],
  },
};
