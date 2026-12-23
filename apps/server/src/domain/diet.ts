import {
  KNOWN_ALLERGENS,
  UNTRACKED_ALLERGEN_MATCHERS,
  type Diet,
} from "@twiggy/shared";

export type DishVegType = "veg" | "egg" | "nonveg";

export interface GuardrailDish {
  name: string;
  vegType: DishVegType;
  jainFriendly: boolean;
  allergens: unknown;
}

export interface GuardrailProfile {
  diet: Diet;
  allergens: readonly string[];
}

export interface GuardrailContext {
  cuisine?: string;
}

export interface DishGuardrailResult {
  allowed: boolean;
  blocked_reasons: string[];
  unverified_allergens: string[];
}

const KNOWN_ALLERGEN_SET = new Set<string>(KNOWN_ALLERGENS);

export function normalizeAllergenToken(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeAllergens(values: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = normalizeAllergenToken(value);
    if (normalized.length > 0 && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

export function dietAllowsDish(diet: Diet, dish: GuardrailDish): boolean {
  switch (diet) {
    case "veg":
      return dish.vegType === "veg";
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg":
      return (
        dish.vegType === "veg" ||
        dish.vegType === "egg" ||
        dish.vegType === "nonveg"
      );
    case "jain":
      return dish.vegType === "veg" && dish.jainFriendly;
  }
}

function validateDishAllergens(raw: unknown): {
  valid: boolean;
  allergens: Set<string>;
} {
  if (!Array.isArray(raw)) {
    return { valid: false, allergens: new Set() };
  }
  const allergens = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string") {
      return { valid: false, allergens: new Set() };
    }
    const normalized = normalizeAllergenToken(value);
    if (!KNOWN_ALLERGEN_SET.has(normalized)) {
      return { valid: false, allergens: new Set() };
    }
    allergens.add(normalized);
  }
  return { valid: true, allergens };
}

function untrackedAllergenMatches(
  token: string,
  dishName: string,
  cuisine: string | undefined,
): boolean {
  const matcher = UNTRACKED_ALLERGEN_MATCHERS[token];
  const namePhrases = matcher?.nameIncludes ?? [token.replaceAll("_", " ")];
  const cuisines = matcher?.cuisines ?? [];
  const lowerName = dishName.toLowerCase();
  if (namePhrases.some((phrase) => lowerName.includes(phrase.toLowerCase()))) {
    return true;
  }
  if (cuisine !== undefined) {
    const lowerCuisine = cuisine.toLowerCase();
    if (cuisines.some((value) => value.toLowerCase() === lowerCuisine)) {
      return true;
    }
  }
  return false;
}

export function evaluateDishForUser(
  dish: GuardrailDish,
  profile: GuardrailProfile,
  context: GuardrailContext = {},
): DishGuardrailResult {
  const blockedReasons: string[] = [];
  const unverifiedAllergens: string[] = [];

  if (!dietAllowsDish(profile.diet, dish)) {
    blockedReasons.push(
      profile.diet === "jain" ? "JAIN_NOT_FRIENDLY" : "DIET_MISMATCH",
    );
  }

  const dishAllergens = validateDishAllergens(dish.allergens);
  if (!dishAllergens.valid) {
    blockedReasons.push("ALLERGEN_METADATA_INVALID");
  }

  for (const allergen of normalizeAllergens(profile.allergens)) {
    if (KNOWN_ALLERGEN_SET.has(allergen)) {
      if (dishAllergens.valid && dishAllergens.allergens.has(allergen)) {
        blockedReasons.push(`ALLERGEN_CONTAINS:${allergen}`);
      }
      continue;
    }

    if (
      untrackedAllergenMatches(allergen, dish.name, context.cuisine)
    ) {
      blockedReasons.push(`ALLERGEN_UNTRACKED_MATCH:${allergen}`);
    } else {
      unverifiedAllergens.push(allergen);
    }
  }

  return {
    allowed: blockedReasons.length === 0,
    blocked_reasons: blockedReasons,
    unverified_allergens: unverifiedAllergens,
  };
}
