import { describe, expect, it } from "vitest";
import {
  CITY_DEFAULTS,
  CITIES,
  evalTokenSchema,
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
});
