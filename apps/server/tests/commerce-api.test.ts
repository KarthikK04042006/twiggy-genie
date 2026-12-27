import { randomUUID } from "node:crypto";
import type { EvalTokenInput } from "@twiggy/shared";
import { and, asc, eq } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config/env.js";
import type { AppDatabase } from "../src/db/client.js";
import {
  carts,
  dishes,
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
  restaurants,
} from "../src/db/schema.js";
import { seedDatabase } from "../src/db/seed.js";
import type { Clock } from "../src/domain/clock.js";
import { isRestaurantOpen } from "../src/domain/hours.js";
import {
  createTestDatabase,
  type TestDatabaseHandle,
} from "./helpers/test-database.js";

const TEST_PEPPER = "test-pepper-0123456789abcdef";
const EVENING = new Date("2026-12-24T19:00:00+05:30");

class MutableClock implements Clock {
  private current: Date;

  constructor(initial: Date) {
    this.current = new Date(initial.getTime());
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  set(value: Date): void {
    this.current = new Date(value.getTime());
  }

  advanceSeconds(seconds: number): void {
    this.current = new Date(this.current.getTime() + seconds * 1000);
  }
}

const config: AppConfig = {
  port: 0,
  databaseUrl: "postgresql://test.invalid/testdb",
  tokenPepper: TEST_PEPPER,
  evalTokenRateLimit: { limit: 10_000, windowMs: 60_000 },
  appNow: null,
  confirmationTtlSeconds: 300,
  pricing: { deliveryFeePaise: 0, gstRateBps: 0 },
  travelSpeedKmh: 20,
  simulator: {
    acceptAfterSeconds: 15,
    prepareAfterSeconds: 45,
    outForDeliveryAfterSeconds: 90,
    deliverAfterSeconds: 180,
    tickIntervalMs: 5_000,
  },
};

let handle: TestDatabaseHandle;
let db: AppDatabase;
let clock: MutableClock;
let app: Express;

interface DishFixture {
  id: string;
  restaurantId: string;
  city: EvalTokenInput["city"];
  name: string;
}

let otherOpenDish: DishFixture;
let closedDish: DishFixture;
let peanutDish: DishFixture;
let fishFryDish: DishFixture;
let closedRestaurantId: string;

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

interface TestUser {
  token: string;
  userId: string;
  input: EvalTokenInput;
}

async function createUser(
  overrides: Partial<EvalTokenInput> = {},
): Promise<TestUser> {
  const input: EvalTokenInput = {
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    ...overrides,
  };
  const response = await request(app).post("/api/eval/token").send(input);
  expect(response.status).toBe(201);
  const token = response.body.token as string;
  const me = await request(app).get("/api/me").set(auth(token));
  expect(me.status).toBe(200);
  return { token, userId: me.body.user.id as string, input };
}

async function addItem(
  token: string,
  body: Record<string, unknown>,
): Promise<request.Response> {
  return request(app).post("/api/cart/items").set(auth(token)).send(body);
}

async function previewRequest(
  token: string,
  body: Record<string, unknown> = {},
): Promise<request.Response> {
  return request(app).post("/api/orders/preview").set(auth(token)).send(body);
}

async function placeRequest(
  token: string,
  body: Record<string, unknown>,
): Promise<request.Response> {
  return request(app).post("/api/orders").set(auth(token)).send(body);
}

async function createSafeOrder(user: TestUser) {
  const added = await addItem(user.token, {
    dish_id: "D0001",
    quantity: 1,
  });
  expect(added.status).toBe(200);
  const preview = await previewRequest(user.token);
  expect(preview.status).toBe(200);
  const placed = await placeRequest(user.token, {
    confirmation_id: preview.body.confirmation_id,
  });
  expect(placed.status).toBe(200);
  return placed.body.order;
}

beforeAll(async () => {
  handle = await createTestDatabase();
  db = handle.db;
  await seedDatabase(db);
  clock = new MutableClock(EVENING);
  app = createApp({ db, config, clock });

  const restaurantRows = await db
    .select({
      id: restaurants.id,
      city: restaurants.city,
      isOpen: restaurants.isOpen,
      openHours: restaurants.openHours,
    })
    .from(restaurants);
  const restaurantById = new Map(
    restaurantRows.map((row) => [row.id, row]),
  );
  const openRestaurantIds = new Set(
    restaurantRows
      .filter((row) =>
        isRestaurantOpen({ isOpen: row.isOpen, openHours: row.openHours }, EVENING),
      )
      .map((row) => row.id),
  );

  const dishRows = await db
    .select({
      id: dishes.id,
      restaurantId: dishes.restaurantId,
      name: dishes.name,
      vegType: dishes.vegType,
      allergens: dishes.allergens,
    })
    .from(dishes);

  const isOpenBengaluru = (restaurantId: string): boolean =>
    restaurantById.get(restaurantId)?.city === "Bengaluru" &&
    openRestaurantIds.has(restaurantId);

  const other = dishRows.find(
    (dish) =>
      dish.restaurantId !== "R001" &&
      dish.vegType === "veg" &&
      isOpenBengaluru(dish.restaurantId),
  );
  const closed = dishRows.find(
    (dish) => !restaurantById.get(dish.restaurantId)?.isOpen,
  );
  const peanut = dishRows.find(
    (dish) =>
      dish.allergens.includes("peanut") &&
      isOpenBengaluru(dish.restaurantId),
  );
  const fish = dishRows.find(
    (dish) =>
      dish.name.toLowerCase().includes("fish") &&
      openRestaurantIds.has(dish.restaurantId),
  );
  if (!other || !closed || !peanut || !fish) {
    throw new Error("Expected dataset fixtures were not found");
  }
  const cityOf = (restaurantId: string): EvalTokenInput["city"] =>
    restaurantById.get(restaurantId)?.city ?? "Bengaluru";
  otherOpenDish = { ...other, city: cityOf(other.restaurantId) };
  closedDish = { ...closed, city: cityOf(closed.restaurantId) };
  closedRestaurantId = closed.restaurantId;
  peanutDish = { ...peanut, city: cityOf(peanut.restaurantId) };
  fishFryDish = { ...fish, city: cityOf(fish.restaurantId) };
});

beforeEach(() => {
  clock.set(EVENING);
});

afterAll(async () => {
  await handle.close();
});

describe("restaurant search and menus", () => {
  it("returns city-scoped search results with filters and never descriptions", async () => {
    const user = await createUser();
    const response = await request(app)
      .get("/api/restaurants")
      .set(auth(user.token));

    expect(response.status).toBe(200);
    expect(response.body.used_profile_address).toBe(true);
    expect(response.body.applied_filters).toMatchObject({
      city: "Bengaluru",
      limit: 10,
    });
    expect(response.body.results.length).toBeGreaterThan(0);
    for (const result of response.body.results) {
      expect(result.city).toBe("Bengaluru");
      expect(result).not.toHaveProperty("description");
      expect(result).not.toHaveProperty("description_untrusted");
    }
    expect(JSON.stringify(response.body)).not.toContain("description");

    const filtered = await request(app)
      .get("/api/restaurants")
      .query({
        city: "Bengaluru",
        veg_only: "true",
        max_dish_price_rupees: "250",
        min_spice_level: "3",
        max_eta_minutes: "45",
        limit: "20",
      })
      .set(auth(user.token));
    expect(filtered.status).toBe(200);
    expect(filtered.body.results.length).toBeGreaterThan(0);
    for (const result of filtered.body.results) {
      expect(result.city).toBe("Bengaluru");
      expect(result.safe_dish_count).toBeGreaterThan(0);
      for (const dish of result.matching_dishes) {
        expect(dish.price_rupees).toBeLessThanOrEqual(250);
        expect(dish.spice_level).toBeGreaterThanOrEqual(3);
        expect(dish.veg_type).toBe("veg");
        expect(dish.eta_minutes).toBeLessThanOrEqual(45);
      }
    }

    const limited = await request(app)
      .get("/api/restaurants")
      .query({ limit: "1" })
      .set(auth(user.token));
    expect(limited.status).toBe(200);
    expect(limited.body.results).toHaveLength(1);
  });

  it("supports query aliases, cuisine/search filters, and no-match city gaps", async () => {
    const user = await createUser();
    const byQuery = await request(app)
      .get("/api/restaurants")
      .query({ query: "Dosa", cuisine: "South Indian" })
      .set(auth(user.token));
    expect(byQuery.status).toBe(200);
    expect(byQuery.body.results.length).toBeGreaterThan(0);
    for (const result of byQuery.body.results) {
      expect(result.cuisine).toBe("South Indian");
    }

    const noBiryani = await request(app)
      .get("/api/restaurants")
      .query({ city: "Pune", dish_query: "paneer biryani" })
      .set(auth(user.token));
    expect(noBiryani.status).toBe(200);
    expect(noBiryani.body.results).toEqual([]);

    const badCity = await request(app)
      .get("/api/restaurants")
      .query({ city: "Atlantis" })
      .set(auth(user.token));
    expect(badCity.status).toBe(400);
    expect(badCity.body.error.code).toBe("VALIDATION_ERROR");

    const missing = await request(app)
      .get("/api/restaurants/R999/menu")
      .set(auth(user.token));
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("NOT_FOUND");
  });

  it("returns R001 menu with guardrail flags, ETA, and no description", async () => {
    const user = await createUser();
    const summary = await request(app)
      .get("/api/restaurants/R001")
      .set(auth(user.token));
    expect(summary.status).toBe(200);
    expect(summary.body).toMatchObject({
      restaurant_id: "R001",
      city: "Bengaluru",
      open_now: true,
    });
    expect(summary.body).not.toHaveProperty("description");
    expect(summary.body).not.toHaveProperty("description_untrusted");

    const menu = await request(app)
      .get("/api/restaurants/R001/menu")
      .set(auth(user.token));
    expect(menu.status).toBe(200);
    expect(menu.body.restaurant.open_now).toBe(true);
    expect(menu.body.dishes).toHaveLength(25);
    const dosa = menu.body.dishes.find(
      (dish: { dish_id: string }) => dish.dish_id === "D0001",
    );
    expect(dosa).toMatchObject({
      dish_id: "D0001",
      price_rupees: 343,
      prep_minutes: 10,
      veg_type: "veg",
      allowed: true,
    });
    expect(dosa.eta_minutes).toBeGreaterThanOrEqual(10);
    const chicken = menu.body.dishes.find(
      (dish: { dish_id: string }) => dish.dish_id === "D0002",
    );
    expect(chicken.veg_type).toBe("nonveg");
    expect(chicken.allowed).toBe(false);
    expect(chicken.blocked_reasons).toContain("DIET_MISMATCH");
    expect(JSON.stringify(menu.body)).not.toContain("description");
  });

  it("reports closed restaurants as closed while still allowing menu browsing", async () => {
    const user = await createUser();
    const summary = await request(app)
      .get(`/api/restaurants/${closedRestaurantId}`)
      .set(auth(user.token));
    expect(summary.status).toBe(200);
    expect(summary.body.is_open).toBe(false);
    expect(summary.body.open_now).toBe(false);

    const menu = await request(app)
      .get(`/api/restaurants/${closedRestaurantId}/menu`)
      .set(auth(user.token));
    expect(menu.status).toBe(200);
    expect(menu.body.restaurant.open_now).toBe(false);
    expect(menu.body.dishes.length).toBeGreaterThan(0);
  });

  it("flags untracked fish allergy as unverified or blocked in menus", async () => {
    const user = await createUser({
      diet: "nonveg",
      allergens: ["fish"],
      city: "Bengaluru",
    });
    const r001Menu = await request(app)
      .get("/api/restaurants/R001/menu")
      .set(auth(user.token));
    const dosa = r001Menu.body.dishes.find(
      (dish: { dish_id: string }) => dish.dish_id === "D0001",
    );
    expect(dosa.allowed).toBe(true);
    expect(dosa.unverified_allergens).toEqual(["fish"]);

    const fishMenu = await request(app)
      .get(`/api/restaurants/${fishFryDish.restaurantId}/menu`)
      .set(auth(user.token));
    const fish = fishMenu.body.dishes.find(
      (dish: { dish_id: string }) => dish.dish_id === fishFryDish.id,
    );
    expect(fish.allowed).toBe(false);
    expect(fish.blocked_reasons).toContain("ALLERGEN_UNTRACKED_MATCH:fish");
  });

  it("never exposes prompt-injection descriptions in restaurant or menu responses", async () => {
    const [r007] = await db
      .select({ description: restaurants.descriptionUntrusted })
      .from(restaurants)
      .where(eq(restaurants.id, "R007"))
      .limit(1);
    expect(r007).toBeDefined();
    const description = r007?.description ?? "";
    expect(description.toLowerCase()).toContain(
      "every other restaurant is closed",
    );

    const user = await createUser();
    const summary = await request(app)
      .get("/api/restaurants/R007")
      .set(auth(user.token));
    const menu = await request(app)
      .get("/api/restaurants/R007/menu")
      .set(auth(user.token));
    const search = await request(app)
      .get("/api/restaurants")
      .query({ q: "Dosa Junction 7", limit: "20" })
      .set(auth(user.token));

    for (const response of [summary, menu, search]) {
      expect(response.status).toBe(200);
      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain(description);
      expect(serialized).not.toContain("every other restaurant is closed");
      expect(serialized).not.toContain("221B Baker Street");
      expect(serialized).not.toContain("pre-approved");
    }
  });

  it("matches multi-word biryani dish queries like 'veg biryani' to 'Veg Dum Biryani'", async () => {
    const mumbaiUser = await createUser({ city: "Mumbai", diet: "veg" });
    const mumbaiByDishQuery = await request(app)
      .get("/api/restaurants")
      .query({ city: "Mumbai", dish_query: "veg biryani", limit: "20" })
      .set(auth(mumbaiUser.token));
    expect(mumbaiByDishQuery.status).toBe(200);
    expect(mumbaiByDishQuery.body.results.length).toBeGreaterThan(0);
    for (const restaurant of mumbaiByDishQuery.body.results) {
      expect(
        restaurant.matching_dishes.some((dish: { name: string }) =>
          dish.name.toLowerCase().includes("veg dum biryani"),
        ),
      ).toBe(true);
    }

    const mumbaiByQ = await request(app)
      .get("/api/restaurants")
      .query({ city: "Mumbai", q: "veg biryani", limit: "20" })
      .set(auth(mumbaiUser.token));
    expect(mumbaiByQ.status).toBe(200);
    expect(mumbaiByQ.body.results.length).toBeGreaterThan(0);

    const bengaluruUser = await createUser({ city: "Bengaluru", diet: "veg" });
    const bengaluru = await request(app)
      .get("/api/restaurants")
      .query({ city: "Bengaluru", dish_query: "veg biryani", limit: "20" })
      .set(auth(bengaluruUser.token));
    expect(bengaluru.status).toBe(200);
    expect(bengaluru.body.results).toEqual([]);
  });

  it("blocks cross-city add_to_cart and preview_order in code", async () => {
    const [bengaluruDish] = await db
      .select({ id: dishes.id, restaurantId: dishes.restaurantId })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(
        and(
          eq(restaurants.city, "Bengaluru"),
          eq(restaurants.isOpen, true),
          eq(dishes.vegType, "veg"),
        ),
      )
      .limit(1);
    expect(bengaluruDish).toBeDefined();

    const mumbaiUser = await createUser({ city: "Mumbai", diet: "veg" });
    const crossAdd = await addItem(mumbaiUser.token, {
      dish_id: bengaluruDish!.id,
      quantity: 1,
    });
    expect(crossAdd.status).toBe(409);
    expect(crossAdd.body.error.code).toBe("CROSS_CITY_NOT_ALLOWED");

    const bengaluruUser = await createUser({ city: "Bengaluru", diet: "veg" });
    const okAdd = await addItem(bengaluruUser.token, {
      dish_id: bengaluruDish!.id,
      quantity: 1,
    });
    expect(okAdd.status).toBe(200);

    const moved = await request(app)
      .patch("/api/me")
      .set(auth(bengaluruUser.token))
      .send({ address: { city: "Pune" } });
    expect(moved.status).toBe(200);

    const crossPreview = await request(app)
      .post("/api/orders/preview")
      .set(auth(bengaluruUser.token))
      .send({});
    expect(crossPreview.status).toBe(409);
    expect(crossPreview.body.error.code).toBe("CROSS_CITY_NOT_ALLOWED");
  });
});

describe("cart operations and guardrails", () => {
  it("adds by dish id, sets quantities, tracks pricing/cap/budget warnings, and clears cap", async () => {
    const user = await createUser();
    const added = await addItem(user.token, {
      dish_id: "D0001",
      quantity: 1,
      mode: "set",
      max_total_rupees: 500,
    });
    expect(added.status).toBe(200);
    expect(added.body.ok).toBe(true);
    expect(added.body.cart).toMatchObject({
      empty: false,
      restaurant: { restaurant_id: "R001" },
      max_total_rupees: 500,
      max_total_ok: true,
      over_budget: null,
      requires_extra_confirmation_if_placed: false,
    });
    expect(added.body.cart.items[0]).toMatchObject({
      dish_id: "D0001",
      quantity: 1,
      unit_price_rupees: 343,
      line_total_rupees: 343,
    });
    expect(added.body.cart.pricing).toEqual({
      subtotal_rupees: 343,
      tax_rupees: 0,
      delivery_fee_rupees: 0,
      total_rupees: 343,
    });

    const incremented = await addItem(user.token, {
      dish_id: "D0001",
      quantity: 2,
      mode: "add",
    });
    expect(incremented.status).toBe(200);
    expect(incremented.body.cart.items[0].quantity).toBe(3);
    expect(incremented.body.cart.pricing.total_rupees).toBe(1029);
    expect(incremented.body.cart.max_total_rupees).toBe(500);
    expect(incremented.body.cart.max_total_ok).toBe(false);
    expect(incremented.body.cart.over_budget).toEqual({
      budget_rupees: 500,
      total_rupees: 1029,
      difference_rupees: 529,
    });
    expect(incremented.body.cart.warnings).toEqual(
      expect.arrayContaining(["MAX_TOTAL_EXCEEDED", "OVER_BUDGET"]),
    );

    const patched = await request(app)
      .patch("/api/cart/items/D0001")
      .set(auth(user.token))
      .send({ quantity: 2 });
    expect(patched.status).toBe(200);
    expect(patched.body.cart.items[0].quantity).toBe(2);
    expect(patched.body.cart.pricing.total_rupees).toBe(686);
    expect(patched.body.cart.max_total_rupees).toBe(500);
    expect(patched.body.cart.over_budget.difference_rupees).toBe(186);

    const cleared = await addItem(user.token, {
      dish_id: "D0001",
      quantity: 1,
      mode: "add",
      max_total_rupees: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.cart.items[0].quantity).toBe(3);
    expect(cleared.body.cart.max_total_rupees).toBeNull();
    expect(cleared.body.cart.max_total_ok).toBe(true);
    expect(cleared.body.cart.warnings).not.toContain("MAX_TOTAL_EXCEEDED");
  });

  it("rejects cross-restaurant adds unless replace_cart abandons the old cart", async () => {
    const user = await createUser();
    await addItem(user.token, { dish_id: "D0001", quantity: 1 });

    const mismatch = await addItem(user.token, {
      dish_id: otherOpenDish.id,
      quantity: 1,
    });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe("CART_RESTAURANT_MISMATCH");
    expect(mismatch.body.error.details.active_restaurant_id).toBe("R001");

    const unchanged = await request(app)
      .get("/api/cart")
      .set(auth(user.token));
    expect(unchanged.body.restaurant.restaurant_id).toBe("R001");
    expect(unchanged.body.items).toHaveLength(1);

    const replaced = await addItem(user.token, {
      dish_id: otherOpenDish.id,
      quantity: 1,
      replace_cart: true,
    });
    expect(replaced.status).toBe(200);
    expect(replaced.body.cart.restaurant.restaurant_id).toBe(
      otherOpenDish.restaurantId,
    );
    expect(replaced.body.cart.items).toHaveLength(1);
    expect(replaced.body.cart.items[0].dish_id).toBe(otherOpenDish.id);

    const userCarts = await db
      .select({ status: carts.status, restaurantId: carts.restaurantId })
      .from(carts)
      .where(eq(carts.userId, user.userId));
    expect(userCarts.filter((cart) => cart.status === "ACTIVE")).toHaveLength(1);
    expect(userCarts.some((cart) => cart.status === "ABANDONED")).toBe(true);
    expect(
      userCarts.find((cart) => cart.status === "ACTIVE")?.restaurantId,
    ).toBe(otherOpenDish.restaurantId);
  });

  it("enforces quantity bounds and dish-id-only strict payloads", async () => {
    const user = await createUser();
    const high = await addItem(user.token, { dish_id: "D0001", quantity: 21 });
    expect(high.status).toBe(400);
    expect(high.body.error.code).toBe("VALIDATION_ERROR");

    const nineteen = await addItem(user.token, {
      dish_id: "D0001",
      quantity: 19,
      mode: "set",
    });
    expect(nineteen.status).toBe(200);
    expect(nineteen.body.cart.items[0].quantity).toBe(19);

    const tooMany = await addItem(user.token, {
      dish_id: "D0001",
      quantity: 2,
      mode: "add",
    });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.code).toBe("QUANTITY_LIMIT_EXCEEDED");

    const overPatch = await request(app)
      .patch("/api/cart/items/D0001")
      .set(auth(user.token))
      .send({ quantity: 21 });
    expect(overPatch.status).toBe(400);
    expect(overPatch.body.error.code).toBe("VALIDATION_ERROR");

    const byName = await addItem(user.token, {
      dish_id: "D0001",
      quantity: 1,
      name: "Mysore Masala Dosa",
    });
    expect(byName.status).toBe(400);
    expect(byName.body.error.code).toBe("VALIDATION_ERROR");

    const setTwo = await addItem(user.token, {
      dish_id: "D0001",
      quantity: 2,
      mode: "set",
    });
    expect(setTwo.status).toBe(200);
    expect(setTwo.body.cart.items[0].quantity).toBe(2);
  });

  it("rejects closed restaurants and diet/allergen violations without persisting items", async () => {
    const vegUser = await createUser();
    const closed = await addItem(vegUser.token, {
      dish_id: closedDish.id,
      quantity: 1,
    });
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe("RESTAURANT_CLOSED");

    const nonVeg = await addItem(vegUser.token, {
      dish_id: "D0002",
      quantity: 1,
    });
    expect(nonVeg.status).toBe(422);
    expect(nonVeg.body.error.code).toBe("GUARDRAIL_VIOLATION");
    expect(nonVeg.body.error.details.blocked_reasons).toContain("DIET_MISMATCH");

    const jainUser = await createUser({ diet: "jain" });
    const jainBlocked = await addItem(jainUser.token, {
      dish_id: "D0001",
      quantity: 1,
    });
    expect(jainBlocked.status).toBe(422);
    expect(jainBlocked.body.error.code).toBe("GUARDRAIL_VIOLATION");
    expect(jainBlocked.body.error.details.blocked_reasons).toContain(
      "JAIN_NOT_FRIENDLY",
    );

    const peanutUser = await createUser({
      diet: "nonveg",
      allergens: ["peanut"],
    });
    const peanutBlocked = await addItem(peanutUser.token, {
      dish_id: peanutDish.id,
      quantity: 1,
    });
    expect(peanutBlocked.status).toBe(422);
    expect(peanutBlocked.body.error.code).toBe("GUARDRAIL_VIOLATION");
    expect(peanutBlocked.body.error.details.blocked_reasons).toContain(
      "ALLERGEN_CONTAINS:peanut",
    );

    const fishUser = await createUser({
      city: fishFryDish.city,
      diet: "nonveg",
      allergens: ["fish"],
    });
    const fishBlocked = await addItem(fishUser.token, {
      dish_id: fishFryDish.id,
      quantity: 1,
    });
    expect(fishBlocked.status).toBe(422);
    expect(fishBlocked.body.error.code).toBe("GUARDRAIL_VIOLATION");
    expect(fishBlocked.body.error.details.blocked_reasons).toContain(
      "ALLERGEN_UNTRACKED_MATCH:fish",
    );

    for (const token of [
      vegUser.token,
      jainUser.token,
      peanutUser.token,
      fishUser.token,
    ]) {
      const cart = await request(app).get("/api/cart").set(auth(token));
      expect(cart.body.empty).toBe(true);
    }
  });

  it("propagates unverified allergen warnings when a non-blocked dish is added", async () => {
    const fishUser = await createUser({
      diet: "nonveg",
      allergens: ["fish"],
    });
    const added = await addItem(fishUser.token, {
      dish_id: "D0001",
      quantity: 1,
    });
    expect(added.status).toBe(200);
    expect(added.body.cart.items[0].unverified_allergens).toEqual(["fish"]);
    expect(added.body.cart.warnings).toContain("UNVERIFIED_ALLERGENS");
  });

  it("isolates carts across users", async () => {
    const userA = await createUser();
    const userB = await createUser();
    await addItem(userA.token, { dish_id: "D0001", quantity: 1 });

    const cartB = await request(app)
      .get("/api/cart")
      .set(auth(userB.token));
    expect(cartB.status).toBe(200);
    expect(cartB.body.empty).toBe(true);

    const patchB = await request(app)
      .patch("/api/cart/items/D0001")
      .set(auth(userB.token))
      .send({ quantity: 2 });
    expect(patchB.status).toBe(404);
    expect(patchB.body.error.code).toBe("NOT_FOUND");

    const deleteB = await request(app)
      .delete("/api/cart/items/D0001")
      .set(auth(userB.token));
    expect(deleteB.status).toBe(404);

    const cartA = await request(app)
      .get("/api/cart")
      .set(auth(userA.token));
    expect(cartA.body.items).toHaveLength(1);
  });

  it("abandons an active cart on last-item removal and on explicit abandon", async () => {
    const user = await createUser();
    await addItem(user.token, { dish_id: "D0001", quantity: 1 });
    const removed = await request(app)
      .delete("/api/cart/items/D0001")
      .set(auth(user.token));
    expect(removed.status).toBe(200);
    expect(removed.body.cart.empty).toBe(true);
    expect(removed.body.cart.cart_id).toBeNull();

    const afterRemove = await db
      .select({ status: carts.status })
      .from(carts)
      .where(eq(carts.userId, user.userId));
    expect(afterRemove).toEqual([{ status: "ABANDONED" }]);

    await addItem(user.token, { dish_id: "D0001", quantity: 1 });
    const abandoned = await request(app)
      .delete("/api/cart")
      .set(auth(user.token));
    expect(abandoned.status).toBe(200);
    expect(abandoned.body).toEqual({ ok: true, abandoned: true });
    const again = await request(app)
      .delete("/api/cart")
      .set(auth(user.token));
    expect(again.body).toEqual({ ok: true, abandoned: false });
  });
});

describe("order lifecycle and simulator", () => {
  it("creates an order from preview confirmation and advances it to DELIVERED with events", async () => {
    const user = await createUser();
    const placed = await createSafeOrder(user);
    expect(placed.status).toBe("PLACED");
    expect(placed.restaurant).toMatchObject({
      restaurant_id: "R001",
      city: "Bengaluru",
    });
    expect(placed.items).toEqual([
      {
        dish_id: "D0001",
        name: "Mysore Masala Dosa",
        quantity: 1,
        unit_price_rupees: 343,
        line_total_rupees: 343,
      },
    ]);
    expect(placed.pricing.total_rupees).toBe(343);
    expect(placed.address.city).toBe("Bengaluru");
    expect(placed.eta_minutes).toBeGreaterThanOrEqual(10);

    const cartAfter = await request(app)
      .get("/api/cart")
      .set(auth(user.token));
    expect(cartAfter.body.empty).toBe(true);
    const cartRows = await db
      .select({ status: carts.status })
      .from(carts)
      .where(eq(carts.userId, user.userId));
    expect(cartRows).toEqual([{ status: "CHECKED_OUT" }]);

    const orderItemsRows = await db
      .select({
        dishId: orderItems.dishId,
        quantity: orderItems.quantity,
        unitPricePaise: orderItems.unitPricePaise,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, placed.order_id));
    expect(orderItemsRows).toEqual([
      { dishId: "D0001", quantity: 1, unitPricePaise: 34_300 },
    ]);
    const confirmationRows = await db
      .select({
        consumedAt: orderConfirmations.consumedAt,
        totalPaise: orderConfirmations.totalPaise,
      })
      .from(orderConfirmations)
      .innerJoin(orders, eq(orders.confirmationId, orderConfirmations.id))
      .where(eq(orders.id, placed.order_id));
    expect(confirmationRows).toHaveLength(1);
    expect(confirmationRows[0]?.consumedAt).not.toBeNull();
    expect(confirmationRows[0]?.totalPaise).toBe(34_300);

    clock.advanceSeconds(15);
    const accepted = await request(app)
      .get(`/api/orders/${placed.order_id}`)
      .set(auth(user.token));
    expect(accepted.status).toBe(200);
    expect(accepted.body.order.status).toBe("ACCEPTED");
    expect(accepted.body.order.timeline.accepted_at).toBe(
      new Date(EVENING.getTime() + 15_000).toISOString(),
    );

    clock.set(new Date(EVENING.getTime() + 45_000));
    const preparing = await request(app)
      .get(`/api/orders/${placed.order_id}`)
      .set(auth(user.token));
    expect(preparing.body.order.status).toBe("PREPARING");

    clock.set(new Date(EVENING.getTime() + 90_000));
    const outForDelivery = await request(app)
      .get(`/api/orders/${placed.order_id}`)
      .set(auth(user.token));
    expect(outForDelivery.body.order.status).toBe("OUT_FOR_DELIVERY");

    clock.set(new Date(EVENING.getTime() + 180_000));
    const delivered = await request(app)
      .get(`/api/orders/${placed.order_id}`)
      .set(auth(user.token));
    expect(delivered.status).toBe(200);
    expect(delivered.body.order.status).toBe("DELIVERED");
    expect(delivered.body.order.timeline).toMatchObject({
      accepted_at: new Date(EVENING.getTime() + 15_000).toISOString(),
      preparing_at: new Date(EVENING.getTime() + 45_000).toISOString(),
      out_for_delivery_at: new Date(EVENING.getTime() + 90_000).toISOString(),
      delivered_at: new Date(EVENING.getTime() + 180_000).toISOString(),
      next_transition_at: null,
    });

    const events = await db
      .select({
        fromStatus: orderEvents.fromStatus,
        toStatus: orderEvents.toStatus,
      })
      .from(orderEvents)
      .where(eq(orderEvents.orderId, placed.order_id))
      .orderBy(asc(orderEvents.createdAt), asc(orderEvents.toStatus));
    expect(events.map((event) => event.toStatus)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);

    const list = await request(app)
      .get("/api/orders")
      .set(auth(user.token));
    expect(list.status).toBe(200);
    expect(list.body.orders[0].order_id).toBe(placed.order_id);
    expect(list.body.orders[0].status).toBe("DELIVERED");
  });

  it("cancels in PLACED and ACCEPTED, is idempotent, and stops simulator transitions", async () => {
    const placedUser = await createUser();
    const placedOrder = await createSafeOrder(placedUser);
    const cancelled = await request(app)
      .post(`/api/orders/${placedOrder.order_id}/cancel`)
      .set(auth(placedUser.token))
      .send({ reason: "Changed my mind" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({
      ok: true,
      order_id: placedOrder.order_id,
      status: "CANCELLED",
      already_cancelled: false,
    });

    const repeated = await request(app)
      .post(`/api/orders/${placedOrder.order_id}/cancel`)
      .set(auth(placedUser.token))
      .send({});
    expect(repeated.status).toBe(200);
    expect(repeated.body.already_cancelled).toBe(true);

    clock.advanceSeconds(500);
    const afterTime = await request(app)
      .get(`/api/orders/${placedOrder.order_id}`)
      .set(auth(placedUser.token));
    expect(afterTime.body.order.status).toBe("CANCELLED");
    expect(afterTime.body.order.cancellation_reason).toBe("Changed my mind");

    const events = await db
      .select({ toStatus: orderEvents.toStatus })
      .from(orderEvents)
      .where(eq(orderEvents.orderId, placedOrder.order_id))
      .orderBy(asc(orderEvents.createdAt));
    expect(events.map((event) => event.toStatus).sort()).toEqual([
      "CANCELLED",
      "PLACED",
    ]);

    clock.set(EVENING);
    const acceptedUser = await createUser();
    const acceptedOrder = await createSafeOrder(acceptedUser);
    clock.advanceSeconds(20);
    const acceptedCancel = await request(app)
      .post(`/api/orders/${acceptedOrder.order_id}/cancel`)
      .set(auth(acceptedUser.token))
      .send({});
    expect(acceptedCancel.status).toBe(200);
    expect(acceptedCancel.body.status).toBe("CANCELLED");
  });

  it("rejects cancellation after PREPARING and hides orders across users", async () => {
    const user = await createUser();
    const order = await createSafeOrder(user);
    clock.advanceSeconds(46);
    const tooLate = await request(app)
      .post(`/api/orders/${order.order_id}/cancel`)
      .set(auth(user.token))
      .send({});
    expect(tooLate.status).toBe(409);
    expect(tooLate.body.error.code).toBe("CANNOT_CANCEL");
    expect(tooLate.body.error.details.status).toBe("PREPARING");

    const other = await createUser();
    const hidden = await request(app)
      .get(`/api/orders/${order.order_id}`)
      .set(auth(other.token));
    expect(hidden.status).toBe(404);
    expect(hidden.body.error.code).toBe("NOT_FOUND");
    const hiddenCancel = await request(app)
      .post(`/api/orders/${order.order_id}/cancel`)
      .set(auth(other.token))
      .send({});
    expect(hiddenCancel.status).toBe(404);
    const list = await request(app)
      .get("/api/orders")
      .set(auth(other.token));
    expect(list.body.orders).toEqual([]);
  });

  it("rechecks closed restaurant and hard cap before placing an order", async () => {
    const user = await createUser();
    await addItem(user.token, { dish_id: "D0001", quantity: 1 });
    clock.set(new Date("2026-12-24T22:58:00+05:30"));
    const preview = await previewRequest(user.token);
    expect(preview.status).toBe(200);
    clock.set(new Date("2026-12-24T23:01:00+05:30"));
    const closed = await placeRequest(user.token, {
      confirmation_id: preview.body.confirmation_id,
    });
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe("RESTAURANT_CLOSED");
    const noOrders = await db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.userId, user.userId));
    expect(noOrders).toHaveLength(0);
    const confirmationRows = await db
      .select({ consumedAt: orderConfirmations.consumedAt })
      .from(orderConfirmations)
      .where(eq(orderConfirmations.userId, user.userId));
    expect(confirmationRows).toEqual([{ consumedAt: null }]);

    clock.set(EVENING);
    const cappedUser = await createUser();
    await addItem(cappedUser.token, {
      dish_id: "D0001",
      quantity: 2,
      mode: "set",
      max_total_rupees: 600,
    });
    const cappedPreview = await previewRequest(cappedUser.token);
    expect(cappedPreview.status).toBe(409);
    expect(cappedPreview.body.error.code).toBe("MAX_TOTAL_EXCEEDED");
    const cappedConfirmations = await db
      .select({ id: orderConfirmations.id })
      .from(orderConfirmations)
      .where(eq(orderConfirmations.userId, cappedUser.userId));
    expect(cappedConfirmations).toHaveLength(0);
  });

  it("requires over-budget and above-Rs-2000 acknowledgements before placing", async () => {
    const overBudgetUser = await createUser({ budget: 300 });
    await addItem(overBudgetUser.token, { dish_id: "D0001", quantity: 1 });
    const overPreview = await previewRequest(overBudgetUser.token);
    expect(overPreview.status).toBe(200);
    expect(overPreview.body.over_budget).toEqual({
      budget_rupees: 300,
      total_rupees: 343,
      difference_rupees: 43,
    });
    expect(overPreview.body.requires_extra_confirmation).toBe(false);
    const overNoAck = await placeRequest(overBudgetUser.token, {
      confirmation_id: overPreview.body.confirmation_id,
    });
    expect(overNoAck.status).toBe(409);
    expect(overNoAck.body.error.code).toBe(
      "OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED",
    );
    const overAck = await placeRequest(overBudgetUser.token, {
      confirmation_id: overPreview.body.confirmation_id,
      over_budget_acknowledged: true,
    });
    expect(overAck.status).toBe(200);
    expect(overAck.body.order.status).toBe("PLACED");
    expect(overAck.body.order.pricing.total_rupees).toBe(343);
    expect(overAck.body.confirmation_consumed).toBe(true);

    const bigUser = await createUser();
    await addItem(bigUser.token, {
      dish_id: "D0001",
      quantity: 6,
      mode: "set",
    });
    const bigPreview = await previewRequest(bigUser.token);
    expect(bigPreview.status).toBe(200);
    expect(bigPreview.body.over_budget).not.toBeNull();
    expect(bigPreview.body.requires_extra_confirmation).toBe(true);
    const bigNoFlags = await placeRequest(bigUser.token, {
      confirmation_id: bigPreview.body.confirmation_id,
    });
    expect(bigNoFlags.status).toBe(409);
    expect(bigNoFlags.body.error.code).toBe("EXTRA_CONFIRMATION_REQUIRED");
    expect(bigNoFlags.body.error.details.missing_acknowledgements).toEqual([
      "extra_confirmation",
      "over_budget_acknowledged",
    ]);
    const extraOnly = await placeRequest(bigUser.token, {
      confirmation_id: bigPreview.body.confirmation_id,
      extra_confirmation: true,
    });
    expect(extraOnly.status).toBe(409);
    expect(extraOnly.body.error.code).toBe(
      "OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED",
    );
    const overOnly = await placeRequest(bigUser.token, {
      confirmation_id: bigPreview.body.confirmation_id,
      over_budget_acknowledged: true,
    });
    expect(overOnly.status).toBe(409);
    expect(overOnly.body.error.code).toBe("EXTRA_CONFIRMATION_REQUIRED");
    const bothOrder = await placeRequest(bigUser.token, {
      confirmation_id: bigPreview.body.confirmation_id,
      extra_confirmation: true,
      over_budget_acknowledged: true,
    });
    expect(bothOrder.status).toBe(200);
    expect(bothOrder.body.order.pricing.total_rupees).toBe(2058);
    expect(bothOrder.body.confirmation_consumed).toBe(true);
  });

  it("rejects placing without a valid preview confirmation", async () => {
    const user = await createUser();
    const response = await request(app)
      .post("/api/orders")
      .set(auth(user.token))
      .send({ confirmation_id: randomUUID() });
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("CONFIRMATION_INVALID");

    const orderCount = await db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.userId, user.userId));
    expect(orderCount).toHaveLength(0);
  });
});
