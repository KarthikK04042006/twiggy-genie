import { describe, expect, it } from "vitest";
import { computeCartFingerprint } from "../src/domain/confirmations.js";
import { evaluateDishForUser, dietAllowsDish } from "../src/domain/diet.js";
import {
  deliveryEtaMinutes,
  etaBetweenPoints,
  haversineDistanceKm,
  travelMinutes,
} from "../src/domain/eta.js";
import {
  formatIstHHMM,
  getIstMinutesOfDay,
  isRestaurantOpen,
  isWithinOpenHours,
  parseOpenHours,
} from "../src/domain/hours.js";
import {
  calculatePricing,
  getOverBudgetWarning,
  isWithinMaxTotal,
  paiseToRupees,
  pricingToRupees,
  requiresExtraConfirmation,
} from "../src/domain/pricing.js";
import {
  isCancellableOrderStatus,
  nextOrderStatus,
  nextTransitionAtForStatus,
} from "../src/domain/simulator.js";

const timings = {
  acceptAfterSeconds: 15,
  prepareAfterSeconds: 45,
  outForDeliveryAfterSeconds: 90,
  deliverAfterSeconds: 180,
};

describe("opening hours", () => {
  it("uses Asia/Kolkata regardless of UTC date", () => {
    const eveningIst = new Date("2026-12-24T13:30:00Z");
    expect(formatIstHHMM(eveningIst)).toBe("19:00");
    expect(getIstMinutesOfDay(eveningIst)).toBe(19 * 60);
    expect(formatIstHHMM(new Date("2026-12-24T19:00:00+05:30"))).toBe("19:00");
  });

  it("handles normal hours and the closing boundary", () => {
    expect(isWithinOpenHours("10:00-23:00", new Date("2026-12-24T19:00:00+05:30"))).toBe(true);
    expect(isWithinOpenHours("10:00-23:00", new Date("2026-12-24T10:00:00+05:30"))).toBe(true);
    expect(isWithinOpenHours("10:00-23:00", new Date("2026-12-24T09:59:00+05:30"))).toBe(false);
    expect(isWithinOpenHours("10:00-23:00", new Date("2026-12-24T23:00:00+05:30"))).toBe(false);
  });

  it("handles midnight-crossing hours before and after midnight", () => {
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-24T19:00:00+05:30"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-25T01:30:00+05:30"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-25T02:00:00+05:30"))).toBe(false);
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-25T03:00:00+05:30"))).toBe(false);
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-24T17:59:00+05:30"))).toBe(false);
  });

  it("lets is_open false override open hours and rejects malformed hours", () => {
    const evening = new Date("2026-12-24T19:00:00+05:30");
    expect(isRestaurantOpen({ isOpen: false, openHours: "10:00-23:00" }, evening)).toBe(false);
    expect(isRestaurantOpen({ isOpen: true, openHours: "10:00-23:00" }, evening)).toBe(true);
    expect(isRestaurantOpen({ isOpen: true, openHours: "bad" }, evening)).toBe(false);
    expect(parseOpenHours("10:00-10:00")).toBeNull();
    expect(parseOpenHours("18:00-02:00")).toEqual({
      startMinutes: 18 * 60,
      endMinutes: 2 * 60,
    });
  });
});

describe("delivery ETA", () => {
  it("computes haversine distance and travel at 20 km/h", () => {
    const distance = haversineDistanceKm(0, 0, 0, 1);
    expect(distance).toBeGreaterThan(111);
    expect(distance).toBeLessThan(111.3);
    expect(travelMinutes(distance)).toBeCloseTo((distance / 20) * 60, 6);
    expect(deliveryEtaMinutes(10, 0)).toBe(10);
    expect(deliveryEtaMinutes(10, distance)).toBe(
      Math.ceil(10 + (distance / 20) * 60),
    );
  });

  it("uses prep plus travel and ceil; same point equals prep", () => {
    const point = { lat: 12.96801, lng: 77.5871 };
    expect(etaBetweenPoints(18, point, point)).toBe(18);
    const eta = etaBetweenPoints(
      10,
      { lat: 12.96801, lng: 77.5871 },
      { lat: 12.9352, lng: 77.6245 },
    );
    const expectedDistance = haversineDistanceKm(
      12.96801,
      77.5871,
      12.9352,
      77.6245,
    );
    expect(eta).toBe(Math.ceil(10 + (expectedDistance / 20) * 60));
  });

  it("rejects invalid distance and speed values", () => {
    expect(() => travelMinutes(-1)).toThrow();
    expect(() => travelMinutes(1, 0)).toThrow();
    expect(() => deliveryEtaMinutes(-1, 1)).toThrow();
  });
});

describe("pricing", () => {
  it("computes subtotal with zero default fees and configurable fee/tax", () => {
    const zero = calculatePricing(
      [
        { pricePaise: 34_300, quantity: 2 },
        { pricePaise: 10_000, quantity: 1 },
      ],
      { deliveryFeePaise: 0, gstRateBps: 0 },
    );
    expect(zero).toEqual({
      subtotalPaise: 78_600,
      taxPaise: 0,
      deliveryFeePaise: 0,
      totalPaise: 78_600,
    });
    const configured = calculatePricing(
      [{ pricePaise: 10_000, quantity: 1 }],
      { deliveryFeePaise: 2_500, gstRateBps: 500 },
    );
    expect(configured).toEqual({
      subtotalPaise: 10_000,
      taxPaise: 500,
      deliveryFeePaise: 2_500,
      totalPaise: 13_000,
    });
    expect(pricingToRupees(configured)).toEqual({
      subtotal_rupees: 100,
      tax_rupees: 5,
      delivery_fee_rupees: 25,
      total_rupees: 130,
    });
    expect(paiseToRupees(34_350)).toBe(343.5);
  });

  it("applies the Rs 2000 rule strictly above the boundary", () => {
    expect(requiresExtraConfirmation(200_000)).toBe(false);
    expect(requiresExtraConfirmation(200_001)).toBe(true);
  });

  it("reports soft budget overage and enforces hard total caps inclusively", () => {
    expect(getOverBudgetWarning(50_000, 50_000)).toBeNull();
    expect(getOverBudgetWarning(65_050, 50_000)).toEqual({
      budget_rupees: 500,
      total_rupees: 650.5,
      difference_rupees: 150.5,
    });
    expect(isWithinMaxTotal(30_000, null)).toBe(true);
    expect(isWithinMaxTotal(30_000, 30_000)).toBe(true);
    expect(isWithinMaxTotal(30_001, 30_000)).toBe(false);
  });
});

describe("diet and allergen guardrails", () => {
  const vegDish = {
    name: "Paneer Curry",
    vegType: "veg" as const,
    jainFriendly: true,
    allergens: ["dairy"],
  };
  const eggDish = {
    name: "Egg Curry",
    vegType: "egg" as const,
    jainFriendly: false,
    allergens: ["egg"],
  };
  const nonVegDish = {
    name: "Chicken Curry",
    vegType: "nonveg" as const,
    jainFriendly: false,
    allergens: [],
  };

  it("maps all four diets", () => {
    expect(dietAllowsDish("veg", vegDish)).toBe(true);
    expect(dietAllowsDish("veg", eggDish)).toBe(false);
    expect(dietAllowsDish("eggetarian", eggDish)).toBe(true);
    expect(dietAllowsDish("eggetarian", nonVegDish)).toBe(false);
    expect(dietAllowsDish("nonveg", nonVegDish)).toBe(true);
    expect(dietAllowsDish("jain", vegDish)).toBe(true);
    expect(dietAllowsDish("jain", { ...vegDish, jainFriendly: false })).toBe(false);
    expect(dietAllowsDish("jain", eggDish)).toBe(false);
  });

  it("blocks known allergens and allows explicit empty arrays", () => {
    const blocked = evaluateDishForUser(vegDish, {
      diet: "veg",
      allergens: ["dairy"],
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.blocked_reasons).toContain("ALLERGEN_CONTAINS:dairy");
    expect(blocked.unverified_allergens).toEqual([]);

    const allowed = evaluateDishForUser(
      { ...vegDish, allergens: [] },
      { diet: "veg", allergens: ["dairy"] },
    );
    expect(allowed).toEqual({
      allowed: true,
      blocked_reasons: [],
      unverified_allergens: [],
    });
  });

  it("blocks malformed allergen metadata", () => {
    for (const allergens of [undefined, null, "dairy", ["unknown"], [1]]) {
      const result = evaluateDishForUser(
        { ...vegDish, allergens },
        { diet: "veg", allergens: [] },
      );
      expect(result.allowed).toBe(false);
      expect(result.blocked_reasons).toContain("ALLERGEN_METADATA_INVALID");
    }
  });

  it("blocks fish allergy against Fish Fry and Seafood, and marks other dishes unverified", () => {
    const profile = { diet: "nonveg" as const, allergens: ["fish"] };
    const fishFry = evaluateDishForUser(
      { ...nonVegDish, name: "Fish Fry", allergens: [] },
      profile,
      { cuisine: "South Indian" },
    );
    expect(fishFry.allowed).toBe(false);
    expect(fishFry.blocked_reasons).toContain("ALLERGEN_UNTRACKED_MATCH:fish");

    const seafood = evaluateDishForUser(
      { ...nonVegDish, name: "Chicken Curry", allergens: [] },
      profile,
      { cuisine: "Seafood" },
    );
    expect(seafood.allowed).toBe(false);
    expect(seafood.blocked_reasons).toContain("ALLERGEN_UNTRACKED_MATCH:fish");

    const other = evaluateDishForUser(
      { ...nonVegDish, name: "Chicken Curry", allergens: [] },
      profile,
      { cuisine: "North Indian" },
    );
    expect(other.allowed).toBe(true);
    expect(other.unverified_allergens).toEqual(["fish"]);
  });

  it("never lets untracked matching relax known allergen or diet blocks", () => {
    const profile = { diet: "veg" as const, allergens: ["fish", "dairy"] };
    const result = evaluateDishForUser(
      {
        name: "Fish Fry",
        vegType: "nonveg",
        jainFriendly: false,
        allergens: ["dairy"],
      },
      profile,
      { cuisine: "Seafood" },
    );
    expect(result.allowed).toBe(false);
    expect(result.blocked_reasons).toEqual(
      expect.arrayContaining([
        "DIET_MISMATCH",
        "ALLERGEN_CONTAINS:dairy",
        "ALLERGEN_UNTRACKED_MATCH:fish",
      ]),
    );
  });
});

describe("simulator helpers and confirmation fingerprint", () => {
  it("advances statuses forward and stops at terminal states", () => {
    expect(nextOrderStatus("PLACED")).toBe("ACCEPTED");
    expect(nextOrderStatus("ACCEPTED")).toBe("PREPARING");
    expect(nextOrderStatus("PREPARING")).toBe("OUT_FOR_DELIVERY");
    expect(nextOrderStatus("OUT_FOR_DELIVERY")).toBe("DELIVERED");
    expect(nextOrderStatus("DELIVERED")).toBeNull();
    expect(nextOrderStatus("CANCELLED")).toBeNull();
    expect(isCancellableOrderStatus("PLACED")).toBe(true);
    expect(isCancellableOrderStatus("ACCEPTED")).toBe(true);
    expect(isCancellableOrderStatus("PREPARING")).toBe(false);
  });

  it("schedules transitions relative to placed_at", () => {
    const placedAt = new Date("2026-12-24T19:00:00+05:30");
    expect(nextTransitionAtForStatus(placedAt, "PLACED", timings)?.toISOString()).toBe(
      new Date(placedAt.getTime() + 15_000).toISOString(),
    );
    expect(nextTransitionAtForStatus(placedAt, "OUT_FOR_DELIVERY", timings)?.toISOString()).toBe(
      new Date(placedAt.getTime() + 180_000).toISOString(),
    );
    expect(nextTransitionAtForStatus(placedAt, "DELIVERED", timings)).toBeNull();
  });

  it("creates stable fingerprints that change with cart inputs", () => {
    const base = {
      restaurantId: "R001",
      items: [
        { dishId: "D0002", quantity: 1 },
        { dishId: "D0001", quantity: 2 },
      ],
      address: {
        id: "addr-1",
        line1: "12 Main Road",
        city: "Pune",
        lat: 18.5,
        lng: 73.8,
      },
      pricingConfig: { deliveryFeePaise: 0, gstRateBps: 0 },
      maxTotalPaise: 50_000,
      profileBudgetPaise: 50_000,
      diet: "veg" as const,
      allergens: ["peanut"],
    };
    const first = computeCartFingerprint(base);
    const reordered = computeCartFingerprint({
      ...base,
      items: [...base.items].reverse(),
    });
    expect(first).toHaveLength(64);
    expect(reordered).toBe(first);
    expect(
      computeCartFingerprint({ ...base, maxTotalPaise: 60_000 }),
    ).not.toBe(first);
    expect(
      computeCartFingerprint({
        ...base,
        items: [{ dishId: "D0001", quantity: 3 }],
      }),
    ).not.toBe(first);
    expect(computeCartFingerprint({ ...base, diet: "jain" })).not.toBe(first);
    expect(
      computeCartFingerprint({ ...base, allergens: ["peanut", "dairy"] }),
    ).not.toBe(first);
    expect(
      computeCartFingerprint({ ...base, allergens: ["Peanut"] }),
    ).toBe(first);
  });
});
