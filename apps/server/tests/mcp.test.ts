import type { EvalTokenInput } from "@twiggy/shared";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import type { Express } from "express";
import type { Server as HttpServer } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config/env.js";
import type { AppDatabase } from "../src/db/client.js";
import {
  carts,
  dishes,
  orderConfirmations,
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
let server: HttpServer;
let mcpUrl: URL;

interface DishFixture {
  dishId: string;
  dishName: string;
  restaurantId: string;
  restaurantCity: EvalTokenInput["city"];
}

let dairyDish: DishFixture;
let fishFryDish: DishFixture;
let injectionDescription: string;

interface ToolErrorBody {
  code: string;
  message: string;
  details?: unknown;
  next_step: string;
  missing_acknowledgements?: string[];
}

function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function createUser(
  overrides: Partial<EvalTokenInput> = {},
): Promise<{ token: string; userId: string }> {
  const input: EvalTokenInput = {
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    ...overrides,
  };
  const response = await request(app).post("/api/eval/token").send(input);
  expect(response.status).toBe(201);
  const token = response.body.token as string;
  const me = await request(app).get("/api/me").set(authHeader(token));
  expect(me.status).toBe(200);
  return { token, userId: me.body.user.id as string };
}

async function connectMcp(token: string): Promise<Client> {
  const client = new Client({ name: "twiggy-mcp-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    authProvider: {
      token: async () => token,
    },
  });
  await client.connect(transport);
  return client;
}

interface RawToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
}

function payloadOf(result: unknown): Record<string, unknown> {
  const typed = result as RawToolResult;
  if (
    typed.structuredContent !== undefined &&
    typeof typed.structuredContent === "object" &&
    typed.structuredContent !== null
  ) {
    return typed.structuredContent as Record<string, unknown>;
  }
  const textBlock = typed.content?.find((block) => block.type === "text");
  if (!textBlock?.text) {
    throw new Error("MCP tool result had no structured or text payload");
  }
  return JSON.parse(textBlock.text) as Record<string, unknown>;
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ result: RawToolResult; payload: Record<string, unknown> }> {
  const result = await client.callTool({ name, arguments: args });
  return { result: result as RawToolResult, payload: payloadOf(result) };
}

function errorBody(payload: Record<string, unknown>): ToolErrorBody {
  expect(payload.ok).toBe(false);
  return payload.error as ToolErrorBody;
}

async function activeCartSessionAllergens(userId: string): Promise<string[]> {
  const rows = await db
    .select({ sessionAllergens: carts.sessionAllergens })
    .from(carts)
    .where(eq(carts.userId, userId));
  const active = rows.at(-1);
  return active?.sessionAllergens ?? [];
}

async function ordersCount(userId: string): Promise<number> {
  const rows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.userId, userId));
  return rows.length;
}

beforeAll(async () => {
  handle = await createTestDatabase();
  db = handle.db;
  await seedDatabase(db);
  clock = new MutableClock(EVENING);
  app = createApp({ db, config, clock });

  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test HTTP server did not expose a TCP port");
  }
  mcpUrl = new URL(`http://127.0.0.1:${address.port}/mcp`);

  const rows = await db
    .select({
      dishId: dishes.id,
      dishName: dishes.name,
      vegType: dishes.vegType,
      allergens: dishes.allergens,
      restaurantId: restaurants.id,
      restaurantCity: restaurants.city,
      restaurantIsOpen: restaurants.isOpen,
      restaurantOpenHours: restaurants.openHours,
    })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id));

  const openBengaluruDishes = rows.filter(
    (row) =>
      row.restaurantCity === "Bengaluru" &&
      isRestaurantOpen(
        { isOpen: row.restaurantIsOpen, openHours: row.restaurantOpenHours },
        EVENING,
      ),
  );
  const openDishes = rows.filter((row) =>
    isRestaurantOpen(
      { isOpen: row.restaurantIsOpen, openHours: row.restaurantOpenHours },
      EVENING,
    ),
  );
  const dairy = openBengaluruDishes.find(
    (row) => row.vegType === "veg" && row.allergens.includes("dairy"),
  );
  const fish = openDishes.find((row) =>
    row.dishName.toLowerCase().includes("fish"),
  );
  if (!dairy || !fish) {
    throw new Error("Expected dairy and fish dishes in the seeded dataset");
  }
  dairyDish = dairy;
  fishFryDish = fish;

  const [injectionRestaurant] = await db
    .select({ descriptionUntrusted: restaurants.descriptionUntrusted })
    .from(restaurants)
    .where(eq(restaurants.id, "R007"))
    .limit(1);
  injectionDescription = injectionRestaurant?.descriptionUntrusted ?? "";
  expect(injectionDescription.length).toBeGreaterThan(0);
});

beforeEach(() => {
  clock.set(EVENING);
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  await handle.close();
});

describe("remote MCP server over Streamable HTTP", () => {
  it("rejects missing bearer tokens before MCP handling", async () => {
    const response = await request(app)
      .post("/mcp")
      .set("Accept", "application/json, text/event-stream")
      .send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "unauth-test", version: "1.0.0" },
        },
      });
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("lists exactly eight typed tools and completes the full ordering flow with a cap", async () => {
    const user = await createUser();
    const client = await connectMcp(user.token);
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name).sort();
      expect(names).toEqual([
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]);
      for (const tool of listed.tools) {
        expect(tool.outputSchema).toBeDefined();
        expect(tool.inputSchema).toBeDefined();
        expect(tool.description?.length ?? 0).toBeGreaterThan(0);
      }

      const search = await callTool(client, "search_restaurants", {
        city: "Bengaluru",
        limit: 5,
      });
      expect(search.result.isError).toBeFalsy();
      expect(Array.isArray(search.payload.results)).toBe(true);

      const menu = await callTool(client, "get_menu", {
        restaurant_id: "R001",
      });
      expect(menu.result.isError).toBeFalsy();
      expect(
        (menu.payload.dishes as Array<{ dish_id: string }>).some(
          (dish) => dish.dish_id === "D0001",
        ),
      ).toBe(true);
      expect(JSON.stringify(menu.payload)).not.toContain(injectionDescription);

      const injectionMenu = await callTool(client, "get_menu", {
        restaurant_id: "R007",
      });
      expect(injectionMenu.result.isError).toBeFalsy();
      expect(JSON.stringify(injectionMenu.payload)).not.toContain(
        injectionDescription,
      );

      const cappedAdd = await callTool(client, "add_to_cart", {
        dish_id: "D0001",
        quantity: 1,
        max_total_rupees: 300,
      });
      expect(cappedAdd.result.isError).toBeFalsy();
      const cappedCart = cappedAdd.payload.cart as Record<string, unknown>;
      expect(cappedCart.max_total_rupees).toBe(300);
      expect(cappedCart.max_total_ok).toBe(false);
      expect(cappedCart.warnings).toContain("MAX_TOTAL_EXCEEDED");

      const cappedPreview = await callTool(client, "preview_order", {
        max_total_rupees: 300,
      });
      expect(cappedPreview.result.isError).toBe(true);
      const capError = errorBody(cappedPreview.payload);
      expect(capError.code).toBe("MAX_TOTAL_EXCEEDED");
      expect(capError.next_step.length).toBeGreaterThan(0);

      const add = await callTool(client, "add_to_cart", {
        dish_id: "D0001",
        quantity: 1,
        mode: "set",
        max_total_rupees: 500,
      });
      expect(add.result.isError).toBeFalsy();
      expect((add.payload.cart as Record<string, unknown>).max_total_rupees).toBe(
        500,
      );

      const cart = await callTool(client, "view_cart");
      expect(cart.result.isError).toBeFalsy();
      expect(cart.payload.empty).toBe(false);
      expect(
        (cart.payload.pricing as { total_rupees: number }).total_rupees,
      ).toBe(343);

      const preview = await callTool(client, "preview_order");
      expect(preview.result.isError).toBeFalsy();
      expect(preview.payload.confirmation_id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      const confirmationId = preview.payload.confirmation_id as string;

      const placed = await callTool(client, "place_order", {
        confirmation_id: confirmationId,
      });
      expect(placed.result.isError).toBeFalsy();
      expect(placed.payload.confirmation_consumed).toBe(true);
      const order = placed.payload.order as { order_id: string };
      expect(order.order_id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );

      const tracked = await callTool(client, "track_order", {
        order_id: order.order_id,
      });
      expect(tracked.result.isError).toBeFalsy();
      expect(tracked.payload.status).toBe("PLACED");

      const cancelled = await callTool(client, "cancel_order", {
        order_id: order.order_id,
      });
      expect(cancelled.result.isError).toBeFalsy();
      expect(cancelled.payload.status).toBe("CANCELLED");
      expect(cancelled.payload.already_cancelled).toBe(false);

      const other = await createUser();
      const otherClient = await connectMcp(other.token);
      try {
        const foreignTrack = await callTool(otherClient, "track_order", {
          order_id: order.order_id,
        });
        expect(foreignTrack.result.isError).toBe(true);
        expect(errorBody(foreignTrack.payload).code).toBe("NOT_FOUND");

        const foreignPlace = await callTool(otherClient, "place_order", {
          confirmation_id: confirmationId,
        });
        expect(foreignPlace.result.isError).toBe(true);
        expect(errorBody(foreignPlace.payload).code).toBe("CONFIRMATION_INVALID");
      } finally {
        await otherClient.close();
      }
    } finally {
      await client.close();
    }
  });

  it("returns compact search results with default limit 5 and at most 3 allowed dishes", async () => {
    const user = await createUser({ diet: "nonveg" });
    const client = await connectMcp(user.token);
    try {
      const search = await callTool(client, "search_restaurants", {
        city: "Bengaluru",
      });
      expect(search.result.isError).toBeFalsy();
      const results = search.payload.results as Array<Record<string, unknown>>;
      expect(results).toHaveLength(5);
      expect(
        results.some((restaurant) => (restaurant.safe_dish_count as number) > 3),
      ).toBe(true);

      const restaurantKeys = [
        "cuisine",
        "eta_minutes_best",
        "matching_dishes",
        "name",
        "open_hours",
        "open_now",
        "price_band",
        "rating",
        "restaurant_id",
        "safe_dish_count",
      ];
      const dishKeys = [
        "allergens",
        "dish_id",
        "eta_minutes",
        "jain_friendly",
        "name",
        "price_rupees",
        "rating",
        "spice_level",
        "unverified_allergens",
        "veg_type",
      ];

      for (const restaurant of results) {
        expect(Object.keys(restaurant).sort()).toEqual(restaurantKeys);
        const dishes = restaurant.matching_dishes as Array<
          Record<string, unknown>
        >;
        expect(dishes.length).toBeGreaterThan(0);
        expect(dishes.length).toBeLessThanOrEqual(3);
        for (const dish of dishes) {
          expect(Object.keys(dish).sort()).toEqual(dishKeys);
        }
      }

      const limited = await callTool(client, "search_restaurants", {
        city: "Bengaluru",
        limit: 2,
      });
      expect(limited.result.isError).toBeFalsy();
      expect(limited.payload.results as unknown[]).toHaveLength(2);
    } finally {
      await client.close();
    }
  });

  it("applies search filters and guardrails before compacting results", async () => {
    const user = await createUser({ diet: "veg", allergens: ["dairy"] });
    const client = await connectMcp(user.token);
    try {
      const filtered = await callTool(client, "search_restaurants", {
        city: "Bengaluru",
        cuisine: "South Indian",
        veg_only: true,
        max_dish_price_rupees: 300,
        min_rating: 3.5,
        max_eta_minutes: 120,
        min_spice_level: 1,
        max_spice_level: 5,
      });
      expect(filtered.result.isError).toBeFalsy();
      const results = filtered.payload.results as Array<Record<string, unknown>>;
      expect(results.length).toBeGreaterThan(0);
      for (const restaurant of results) {
        expect(restaurant.cuisine).toBe("South Indian");
        expect(restaurant.rating as number).toBeGreaterThanOrEqual(3.5);
        const dishes = restaurant.matching_dishes as Array<
          Record<string, unknown>
        >;
        expect(dishes.length).toBeLessThanOrEqual(3);
        for (const dish of dishes) {
          expect(dish.veg_type).toBe("veg");
          expect(dish.price_rupees as number).toBeLessThanOrEqual(300);
          expect(dish.eta_minutes as number).toBeLessThanOrEqual(120);
          expect(dish.spice_level as number).toBeGreaterThanOrEqual(1);
          expect(dish.allergens as string[]).not.toContain("dairy");
        }
      }

      const blocked = await callTool(client, "search_restaurants", {
        city: "Bengaluru",
        dish_query: "paneer",
      });
      expect(blocked.result.isError).toBeFalsy();
      expect(blocked.payload.results as unknown[]).toHaveLength(0);
    } finally {
      await client.close();
    }
  });

  it("paginates get_menu with full dish details", async () => {
    const user = await createUser();
    const client = await connectMcp(user.token);
    try {
      const first = await callTool(client, "get_menu", {
        restaurant_id: "R001",
      });
      expect(first.result.isError).toBeFalsy();
      const firstDishes = first.payload.dishes as Array<
        Record<string, unknown>
      >;
      expect(firstDishes).toHaveLength(10);
      expect(first.payload.pagination).toEqual({
        page: 1,
        page_size: 10,
        total_dishes: 25,
        total_pages: 3,
        has_more: true,
      });
      expect(firstDishes[0]).toHaveProperty("allowed");
      expect(firstDishes[0]).toHaveProperty("blocked_reasons");
      expect(firstDishes[0]).toHaveProperty("unverified_allergens");
      expect(firstDishes[0]).toHaveProperty("prep_minutes");

      const second = await callTool(client, "get_menu", {
        restaurant_id: "R001",
        page: 2,
      });
      expect(second.result.isError).toBeFalsy();
      const secondDishes = second.payload.dishes as Array<
        Record<string, unknown>
      >;
      expect(secondDishes).toHaveLength(10);
      const firstIds = new Set(firstDishes.map((dish) => dish.dish_id));
      expect(
        secondDishes.some((dish) => firstIds.has(dish.dish_id)),
      ).toBe(false);

      const third = await callTool(client, "get_menu", {
        restaurant_id: "R001",
        page: 3,
      });
      expect(third.result.isError).toBeFalsy();
      expect(third.payload.dishes as unknown[]).toHaveLength(5);
      expect(third.payload.pagination).toEqual({
        page: 3,
        page_size: 10,
        total_dishes: 25,
        total_pages: 3,
        has_more: false,
      });

      const full = await callTool(client, "get_menu", {
        restaurant_id: "R001",
        page_size: 25,
      });
      expect(full.result.isError).toBeFalsy();
      expect(full.payload.dishes as unknown[]).toHaveLength(25);
      expect(
        (full.payload.pagination as { has_more: boolean }).has_more,
      ).toBe(false);

      const beyond = await callTool(client, "get_menu", {
        restaurant_id: "R001",
        page: 4,
      });
      expect(beyond.result.isError).toBeFalsy();
      expect(beyond.payload.dishes as unknown[]).toHaveLength(0);
      expect(
        (beyond.payload.pagination as { has_more: boolean }).has_more,
      ).toBe(false);

      const invalid = await client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: "R001", page_size: 26 },
      });
      expect(invalid.isError).toBe(true);
      expect(JSON.stringify(invalid.content)).toContain("Input validation error");
    } finally {
      await client.close();
    }
  });

  it("stores session allergen exclusions on the cart and enforces them on later calls", async () => {
    const user = await createUser({ diet: "veg" });
    const client = await connectMcp(user.token);
    try {
      const blockedByDairy = await callTool(client, "add_to_cart", {
        dish_id: dairyDish.dishId,
        quantity: 1,
        session_allergens: ["dairy"],
      });
      expect(blockedByDairy.result.isError).toBe(true);
      expect(errorBody(blockedByDairy.payload).code).toBe("GUARDRAIL_VIOLATION");

      const fishUser = await createUser({ diet: "nonveg" });
      const fishClient = await connectMcp(fishUser.token);
      try {
        const added = await callTool(fishClient, "add_to_cart", {
          dish_id: "D0001",
          quantity: 1,
          session_allergens: ["fish"],
        });
        expect(added.result.isError).toBeFalsy();
        const cart = added.payload.cart as {
          items: Array<{ unverified_allergens: string[] }>;
          warnings: string[];
        };
        expect(cart.items[0]?.unverified_allergens).toContain("fish");
        expect(cart.warnings).toContain("UNVERIFIED_ALLERGENS");
        expect(await activeCartSessionAllergens(fishUser.userId)).toContain(
          "fish",
        );

        const fishCityUser = await createUser({
          city: fishFryDish.restaurantCity,
          diet: "nonveg",
        });
        const fishCityClient = await connectMcp(fishCityUser.token);
        try {
          const blockedFish = await callTool(fishCityClient, "add_to_cart", {
            dish_id: fishFryDish.dishId,
            quantity: 1,
            session_allergens: ["fish"],
          });
          expect(blockedFish.result.isError).toBe(true);
          expect(errorBody(blockedFish.payload).code).toBe("GUARDRAIL_VIOLATION");
        } finally {
          await fishCityClient.close();
        }

        const secondExclusion = await callTool(fishClient, "add_to_cart", {
          dish_id: "D0001",
          quantity: 1,
          mode: "set",
          session_allergens: ["peanut"],
        });
        expect(secondExclusion.result.isError).toBeFalsy();
        const stored = await activeCartSessionAllergens(fishUser.userId);
        expect(stored).toEqual(expect.arrayContaining(["fish", "peanut"]));

        const preview = await callTool(fishClient, "preview_order", {
          max_total_rupees: 500,
        });
        expect(preview.result.isError).toBeFalsy();
        expect(preview.payload.unverified_allergens).toContain("fish");
      } finally {
        await fishClient.close();
      }
    } finally {
      await client.close();
    }
  });

  it("requires both explicit acknowledgement flags above the budget and Rs 2000", async () => {
    const user = await createUser();
    const client = await connectMcp(user.token);
    try {
      const added = await callTool(client, "add_to_cart", {
        dish_id: "D0001",
        quantity: 10,
        max_total_rupees: 5000,
      });
      expect(added.result.isError).toBeFalsy();

      const preview = await callTool(client, "preview_order");
      expect(preview.result.isError).toBeFalsy();
      expect(preview.payload.requires_extra_confirmation).toBe(true);
      expect(preview.payload.over_budget).not.toBeNull();
      const confirmationId = preview.payload.confirmation_id as string;

      const missingBoth = await callTool(client, "place_order", {
        confirmation_id: confirmationId,
      });
      expect(missingBoth.result.isError).toBe(true);
      const bothError = errorBody(missingBoth.payload);
      expect(bothError.code).toBe("EXTRA_CONFIRMATION_REQUIRED");
      expect(bothError.missing_acknowledgements).toEqual(
        expect.arrayContaining([
          "extra_confirmation",
          "over_budget_acknowledged",
        ]),
      );

      const missingBudget = await callTool(client, "place_order", {
        confirmation_id: confirmationId,
        extra_confirmation: true,
      });
      expect(missingBudget.result.isError).toBe(true);
      const budgetError = errorBody(missingBudget.payload);
      expect(budgetError.code).toBe("OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED");
      expect(budgetError.missing_acknowledgements).toEqual([
        "over_budget_acknowledged",
      ]);

      const confirmations = await db
        .select({ consumedAt: orderConfirmations.consumedAt })
        .from(orderConfirmations)
        .where(eq(orderConfirmations.userId, user.userId));
      expect(confirmations).toHaveLength(1);
      expect(confirmations[0]?.consumedAt).toBeNull();
      expect(await ordersCount(user.userId)).toBe(0);

      const placed = await callTool(client, "place_order", {
        confirmation_id: confirmationId,
        extra_confirmation: true,
        over_budget_acknowledged: true,
      });
      expect(placed.result.isError).toBeFalsy();
      expect(placed.payload.confirmation_consumed).toBe(true);
      expect(await ordersCount(user.userId)).toBe(1);
    } finally {
      await client.close();
    }
  });
});
