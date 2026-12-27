import { describe, expect, it } from "vitest";
import {
  CITY_DEFAULTS,
  CITIES,
  evalTokenSchema,
  mcpGetMenuInputSchema,
  mcpSearchRestaurantsInputSchema,
  profileUpdateSchema,
  signupSchema,
} from "../src/index.js";

describe("shared schemas", () => {
  it("has city defaults for every dataset city", () => {
    expect(Object.keys(CITY_DEFAULTS).sort()).toEqual([...CITIES].sort());
  });

  it("normalizes allergen tokens and removes duplicates", () => {
    const parsed = evalTokenSchema.parse({
      diet: "veg",
      allergens: [" Peanut ", "peanut", "fish"],
      city: "Hyderabad",
    });
    expect(parsed.allergens).toEqual(["peanut", "fish"]);
  });

  it("rejects unknown property and malformed inputs", () => {
    expect(() =>
      evalTokenSchema.parse({
        diet: "veg",
        allergens: [],
        city: "Hyderabad",
        user_id: "someone-else",
      }),
    ).toThrow();

    expect(() =>
      signupSchema.parse({
        email: "not-an-email",
        password: "password123",
        diet: "veg",
        address: { line1: "1 Main", city: "Delhi" },
      }),
    ).toThrow();

    expect(() =>
      profileUpdateSchema.parse({
        address: { lat: 12.9 },
      }),
    ).toThrow();
  });

  it("uses compact MCP search and menu pagination defaults", () => {
    expect(mcpSearchRestaurantsInputSchema.parse({}).limit).toBe(5);
    expect(mcpSearchRestaurantsInputSchema.parse({ limit: 20 }).limit).toBe(20);
    expect(mcpSearchRestaurantsInputSchema.safeParse({ limit: 21 }).success).toBe(
      false,
    );

    expect(
      mcpGetMenuInputSchema.parse({ restaurant_id: "R001" }),
    ).toEqual({
      restaurant_id: "R001",
      page: 1,
      page_size: 10,
    });
    expect(
      mcpGetMenuInputSchema.safeParse({
        restaurant_id: "R001",
        page_size: 26,
      }).success,
    ).toBe(false);
  });

  it("guides search callers to omit city for profile-scoped results", () => {
    expect(mcpSearchRestaurantsInputSchema.shape.city.description).toContain(
      "saved profile city",
    );
    expect(mcpSearchRestaurantsInputSchema.parse({}).city).toBeUndefined();
  });
});
