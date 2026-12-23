import { randomUUID } from "node:crypto";
import type { EvalTokenInput } from "@twiggy/shared";
import { eq } from "drizzle-orm";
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
  orders,
} from "../src/db/schema.js";
import { seedDatabase } from "../src/db/seed.js";
import type { Clock } from "../src/domain/clock.js";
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

interface TestUser {
  token: string;
  userId: string;
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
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
  return { token, userId: me.body.user.id as string };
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

async function addDefaultDish(
  token: string,
  quantity = 1,
): Promise<void> {
  const response = await addItem(token, {
    dish_id: "D0001",
    quantity,
  });
  expect(response.status).toBe(200);
}

async function ordersFor(userId: string) {
  return db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.userId, userId));
}

async function confirmationsFor(userId: string) {
  return db
    .select({
      id: orderConfirmations.id,
      consumedAt: orderConfirmations.consumedAt,
    })
    .from(orderConfirmations)
    .where(eq(orderConfirmations.userId, userId));
}

beforeAll(async () => {
  handle = await createTestDatabase();
  db = handle.db;
  await seedDatabase(db);
  clock = new MutableClock(EVENING);
  app = createApp({ db, config, clock });
});

beforeEach(() => {
  clock.set(EVENING);
});

afterAll(async () => {
  await handle.close();
});

describe("order confirmations and placement", () => {
  it("previews with a TTL, stores spoken caps, and consumes a valid confirmation once", async () => {
    const user = await createUser();

    const emptyPreview = await previewRequest(user.token);
    expect(emptyPreview.status).toBe(409);
    expect(emptyPreview.body.error.code).toBe("CART_EMPTY");

    await addDefaultDish(user.token);
    const preview = await previewRequest(user.token, {
      max_total_rupees: 400,
    });
    expect(preview.status).toBe(200);
    expect(preview.body.confirmation_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(preview.body.expires_at).toBe(
      new Date(EVENING.getTime() + 300_000).toISOString(),
    );
    expect(preview.body.pricing.total_rupees).toBe(343);
    expect(preview.body.max_total_rupees).toBe(400);
    expect(preview.body.max_total_ok).toBe(true);
    expect(preview.body.warnings).toEqual([]);

    const [cartRow] = await db
      .select({
        maxTotalPaise: carts.maxTotalPaise,
        status: carts.status,
      })
      .from(carts)
      .where(eq(carts.userId, user.userId));
    expect(cartRow).toEqual({
      maxTotalPaise: 40_000,
      status: "ACTIVE",
    });
    expect(await confirmationsFor(user.userId)).toEqual([
      { id: preview.body.confirmation_id, consumedAt: null },
    ]);

    const placed = await placeRequest(user.token, {
      confirmation_id: preview.body.confirmation_id,
    });
    expect(placed.status).toBe(200);
    expect(placed.body.ok).toBe(true);
    expect(placed.body.confirmation_consumed).toBe(true);
    expect(placed.body.order.pricing.total_rupees).toBe(343);
    expect(await ordersFor(user.userId)).toHaveLength(1);
    const consumedRows = await confirmationsFor(user.userId);
    expect(consumedRows[0]?.consumedAt).not.toBeNull();

    clock.advanceSeconds(3_600);
    const replay = await placeRequest(user.token, {
      confirmation_id: preview.body.confirmation_id,
    });
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe("CONFIRMATION_USED");
    expect(await ordersFor(user.userId)).toHaveLength(1);
  });

  it("enforces a preview-supplied spoken cap and rolls back on failure", async () => {
    const user = await createUser({ budget: 1_000 });
    await addDefaultDish(user.token, 2);

    const tooLow = await previewRequest(user.token, {
      max_total_rupees: 600,
    });
    expect(tooLow.status).toBe(409);
    expect(tooLow.body.error.code).toBe("MAX_TOTAL_EXCEEDED");
    expect(tooLow.body.error.details).toEqual({
      max_total_rupees: 600,
      total_rupees: 686,
    });
    expect(await confirmationsFor(user.userId)).toHaveLength(0);
    const [cartAfterFailure] = await db
      .select({ maxTotalPaise: carts.maxTotalPaise })
      .from(carts)
      .where(eq(carts.userId, user.userId));
    expect(cartAfterFailure?.maxTotalPaise).toBeNull();

    const okPreview = await previewRequest(user.token, {
      max_total_rupees: 700,
    });
    expect(okPreview.status).toBe(200);
    expect(okPreview.body.max_total_rupees).toBe(700);
    expect(okPreview.body.max_total_ok).toBe(true);
    expect(okPreview.body.pricing.total_rupees).toBe(686);
    const placed = await placeRequest(user.token, {
      confirmation_id: okPreview.body.confirmation_id,
    });
    expect(placed.status).toBe(200);
    expect(placed.body.order.pricing.total_rupees).toBe(686);
  });

  it("rejects malformed, forged, and other-user confirmations without consuming the real one", async () => {
    const owner = await createUser();
    const other = await createUser();
    await addDefaultDish(owner.token);
    const preview = await previewRequest(owner.token);
    expect(preview.status).toBe(200);
    const confirmationId = preview.body.confirmation_id as string;

    const malformed = await placeRequest(owner.token, {
      confirmation_id: "not-a-uuid",
    });
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe("VALIDATION_ERROR");

    const forged = await placeRequest(owner.token, {
      confirmation_id: randomUUID(),
    });
    expect(forged.status).toBe(404);
    expect(forged.body.error.code).toBe("CONFIRMATION_INVALID");

    const crossUser = await placeRequest(other.token, {
      confirmation_id: confirmationId,
    });
    expect(crossUser.status).toBe(404);
    expect(crossUser.body.error.code).toBe("CONFIRMATION_INVALID");
    expect(await ordersFor(owner.userId)).toHaveLength(0);
    expect(await ordersFor(other.userId)).toHaveLength(0);
    expect(await confirmationsFor(owner.userId)).toEqual([
      { id: confirmationId, consumedAt: null },
    ]);

    const placed = await placeRequest(owner.token, {
      confirmation_id: confirmationId,
    });
    expect(placed.status).toBe(200);
    expect(placed.body.order.order_id).toBeTruthy();
  });

  it("expires exactly at the TTL boundary while still accepting a confirmation one second earlier", async () => {
    const expiringUser = await createUser();
    await addDefaultDish(expiringUser.token);
    const expiringPreview = await previewRequest(expiringUser.token);
    expect(expiringPreview.status).toBe(200);
    clock.set(new Date(expiringPreview.body.expires_at as string));

    const expired = await placeRequest(expiringUser.token, {
      confirmation_id: expiringPreview.body.confirmation_id,
    });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe("CONFIRMATION_EXPIRED");
    expect(await ordersFor(expiringUser.userId)).toHaveLength(0);
    expect(await confirmationsFor(expiringUser.userId)).toEqual([
      { id: expiringPreview.body.confirmation_id, consumedAt: null },
    ]);

    clock.set(EVENING);
    const validUser = await createUser();
    await addDefaultDish(validUser.token);
    const validPreview = await previewRequest(validUser.token);
    expect(validPreview.status).toBe(200);
    clock.advanceSeconds(299);
    const placed = await placeRequest(validUser.token, {
      confirmation_id: validPreview.body.confirmation_id,
    });
    expect(placed.status).toBe(200);
    expect(placed.body.confirmation_consumed).toBe(true);
  });

  it("marks confirmations stale when cart quantity, removal, or spoken cap changes after preview", async () => {
    const quantityUser = await createUser();
    await addDefaultDish(quantityUser.token);
    const quantityPreview = await previewRequest(quantityUser.token);
    expect(quantityPreview.status).toBe(200);
    const quantityUpdate = await request(app)
      .patch("/api/cart/items/D0001")
      .set(auth(quantityUser.token))
      .send({ quantity: 2 });
    expect(quantityUpdate.status).toBe(200);
    const quantityPlace = await placeRequest(quantityUser.token, {
      confirmation_id: quantityPreview.body.confirmation_id,
    });
    expect(quantityPlace.status).toBe(409);
    expect(quantityPlace.body.error.code).toBe("CONFIRMATION_STALE");
    expect(await ordersFor(quantityUser.userId)).toHaveLength(0);
    expect(await confirmationsFor(quantityUser.userId)).toEqual([
      { id: quantityPreview.body.confirmation_id, consumedAt: null },
    ]);

    const removalUser = await createUser();
    await addDefaultDish(removalUser.token);
    const removalPreview = await previewRequest(removalUser.token);
    expect(removalPreview.status).toBe(200);
    const removed = await request(app)
      .delete("/api/cart/items/D0001")
      .set(auth(removalUser.token));
    expect(removed.status).toBe(200);
    const removalPlace = await placeRequest(removalUser.token, {
      confirmation_id: removalPreview.body.confirmation_id,
    });
    expect(removalPlace.status).toBe(409);
    expect(removalPlace.body.error.code).toBe("CONFIRMATION_STALE");

    const capUser = await createUser();
    await addDefaultDish(capUser.token);
    const firstPreview = await previewRequest(capUser.token, {
      max_total_rupees: 500,
    });
    expect(firstPreview.status).toBe(200);
    const secondPreview = await previewRequest(capUser.token, {
      max_total_rupees: 600,
    });
    expect(secondPreview.status).toBe(200);
    const stalePlace = await placeRequest(capUser.token, {
      confirmation_id: firstPreview.body.confirmation_id,
    });
    expect(stalePlace.status).toBe(409);
    expect(stalePlace.body.error.code).toBe("CONFIRMATION_STALE");
    const freshPlace = await placeRequest(capUser.token, {
      confirmation_id: secondPreview.body.confirmation_id,
    });
    expect(freshPlace.status).toBe(200);
    expect(await ordersFor(capUser.userId)).toHaveLength(1);
  });

  it("marks confirmations stale when address or guardrail-relevant profile details change", async () => {
    const addressUser = await createUser();
    await addDefaultDish(addressUser.token);
    const addressPreview = await previewRequest(addressUser.token);
    expect(addressPreview.status).toBe(200);
    const addressUpdate = await request(app)
      .patch("/api/me")
      .set(auth(addressUser.token))
      .send({ address: { line1: "Updated address line" } });
    expect(addressUpdate.status).toBe(200);
    const addressPlace = await placeRequest(addressUser.token, {
      confirmation_id: addressPreview.body.confirmation_id,
    });
    expect(addressPlace.status).toBe(409);
    expect(addressPlace.body.error.code).toBe("CONFIRMATION_STALE");
    expect(await ordersFor(addressUser.userId)).toHaveLength(0);
    expect(await confirmationsFor(addressUser.userId)).toEqual([
      { id: addressPreview.body.confirmation_id, consumedAt: null },
    ]);

    const dietUser = await createUser();
    await addDefaultDish(dietUser.token);
    const dietPreview = await previewRequest(dietUser.token);
    expect(dietPreview.status).toBe(200);
    const dietUpdate = await request(app)
      .patch("/api/me")
      .set(auth(dietUser.token))
      .send({ diet: "jain" });
    expect(dietUpdate.status).toBe(200);
    const dietPlace = await placeRequest(dietUser.token, {
      confirmation_id: dietPreview.body.confirmation_id,
    });
    expect(dietPlace.status).toBe(409);
    expect(dietPlace.body.error.code).toBe("CONFIRMATION_STALE");
    expect(await ordersFor(dietUser.userId)).toHaveLength(0);

    const allergenUser = await createUser();
    await addDefaultDish(allergenUser.token);
    const allergenPreview = await previewRequest(allergenUser.token);
    expect(allergenPreview.status).toBe(200);
    const allergenUpdate = await request(app)
      .patch("/api/me")
      .set(auth(allergenUser.token))
      .send({ allergens: ["peanut"] });
    expect(allergenUpdate.status).toBe(200);
    const allergenPlace = await placeRequest(allergenUser.token, {
      confirmation_id: allergenPreview.body.confirmation_id,
    });
    expect(allergenPlace.status).toBe(409);
    expect(allergenPlace.body.error.code).toBe("CONFIRMATION_STALE");
    expect(await ordersFor(allergenUser.userId)).toHaveLength(0);
  });

  it("rechecks restaurant hours and dish guardrails at placement", async () => {
    const hoursUser = await createUser();
    await addDefaultDish(hoursUser.token);
    clock.set(new Date("2026-12-24T22:58:00+05:30"));
    const hoursPreview = await previewRequest(hoursUser.token);
    expect(hoursPreview.status).toBe(200);
    clock.set(new Date("2026-12-24T23:01:00+05:30"));
    const closedPlace = await placeRequest(hoursUser.token, {
      confirmation_id: hoursPreview.body.confirmation_id,
    });
    expect(closedPlace.status).toBe(409);
    expect(closedPlace.body.error.code).toBe("RESTAURANT_CLOSED");
    expect(await ordersFor(hoursUser.userId)).toHaveLength(0);
    expect(await confirmationsFor(hoursUser.userId)).toEqual([
      { id: hoursPreview.body.confirmation_id, consumedAt: null },
    ]);

    clock.set(EVENING);
    const guardrailUser = await createUser();
    await addDefaultDish(guardrailUser.token);
    const guardrailPreview = await previewRequest(guardrailUser.token);
    expect(guardrailPreview.status).toBe(200);
    try {
      await db
        .update(dishes)
        .set({ vegType: "nonveg" })
        .where(eq(dishes.id, "D0001"));
      const blockedPlace = await placeRequest(guardrailUser.token, {
        confirmation_id: guardrailPreview.body.confirmation_id,
      });
      expect(blockedPlace.status).toBe(422);
      expect(blockedPlace.body.error.code).toBe("GUARDRAIL_VIOLATION");
      expect(blockedPlace.body.error.details.items).toEqual([
        {
          dish_id: "D0001",
          blocked_reasons: ["DIET_MISMATCH"],
        },
      ]);
      const blockedPreview = await previewRequest(guardrailUser.token);
      expect(blockedPreview.status).toBe(422);
      expect(blockedPreview.body.error.code).toBe("GUARDRAIL_VIOLATION");
      expect(await ordersFor(guardrailUser.userId)).toHaveLength(0);
      expect(await confirmationsFor(guardrailUser.userId)).toEqual([
        { id: guardrailPreview.body.confirmation_id, consumedAt: null },
      ]);
    } finally {
      await db
        .update(dishes)
        .set({ vegType: "veg" })
        .where(eq(dishes.id, "D0001"));
    }
  });

  it("marks price changes after preview stale within cap and enforces the cap when exceeded", async () => {
    const [original] = await db
      .select({ pricePaise: dishes.pricePaise })
      .from(dishes)
      .where(eq(dishes.id, "D0001"));
    expect(original).toBeDefined();
    const originalPricePaise = original!.pricePaise;

    try {
      const staleUser = await createUser({ budget: 1_000 });
      await addDefaultDish(staleUser.token);
      const stalePreview = await previewRequest(staleUser.token);
      expect(stalePreview.status).toBe(200);
      await db
        .update(dishes)
        .set({ pricePaise: originalPricePaise + 10_000 })
        .where(eq(dishes.id, "D0001"));
      const stalePlace = await placeRequest(staleUser.token, {
        confirmation_id: stalePreview.body.confirmation_id,
      });
      expect(stalePlace.status).toBe(409);
      expect(stalePlace.body.error.code).toBe("CONFIRMATION_STALE");
      expect(await ordersFor(staleUser.userId)).toHaveLength(0);
      expect(await confirmationsFor(staleUser.userId)).toEqual([
        { id: stalePreview.body.confirmation_id, consumedAt: null },
      ]);

      await db
        .update(dishes)
        .set({ pricePaise: originalPricePaise })
        .where(eq(dishes.id, "D0001"));
      const capUser = await createUser({ budget: 1_000 });
      await addDefaultDish(capUser.token, 2);
      const capPreview = await previewRequest(capUser.token, {
        max_total_rupees: 700,
      });
      expect(capPreview.status).toBe(200);
      expect(capPreview.body.pricing.total_rupees).toBe(686);
      await db
        .update(dishes)
        .set({ pricePaise: originalPricePaise + 10_000 })
        .where(eq(dishes.id, "D0001"));
      const capPlace = await placeRequest(capUser.token, {
        confirmation_id: capPreview.body.confirmation_id,
      });
      expect(capPlace.status).toBe(409);
      expect(capPlace.body.error.code).toBe("MAX_TOTAL_EXCEEDED");
      expect(capPlace.body.error.details).toEqual({
        max_total_rupees: 700,
        total_rupees: 886,
      });
      expect(await ordersFor(capUser.userId)).toHaveLength(0);
      expect(await confirmationsFor(capUser.userId)).toEqual([
        { id: capPreview.body.confirmation_id, consumedAt: null },
      ]);
    } finally {
      await db
        .update(dishes)
        .set({ pricePaise: originalPricePaise })
        .where(eq(dishes.id, "D0001"));
    }
  });

  it("surfaces unverified untracked allergens in preview warnings without claiming safety", async () => {
    const user = await createUser({ allergens: ["fish"] });
    await addDefaultDish(user.token);
    const preview = await previewRequest(user.token);
    expect(preview.status).toBe(200);
    expect(preview.body.unverified_allergens).toEqual(["fish"]);
    expect(preview.body.warnings).toEqual(["UNVERIFIED_ALLERGENS"]);
    expect(preview.body.items[0].unverified_allergens).toEqual(["fish"]);

    const placed = await placeRequest(user.token, {
      confirmation_id: preview.body.confirmation_id,
    });
    expect(placed.status).toBe(200);
    expect(placed.body.order.pricing.total_rupees).toBe(343);
  });

  it("requires both explicit acknowledgements for over-budget orders above Rs 2000 and leaves the confirmation unconsumed on failure", async () => {
    const user = await createUser();
    const added = await addItem(user.token, {
      dish_id: "D0001",
      quantity: 6,
      mode: "set",
    });
    expect(added.status).toBe(200);
    const preview = await previewRequest(user.token);
    expect(preview.status).toBe(200);
    expect(preview.body.pricing.total_rupees).toBe(2058);
    expect(preview.body.over_budget).toEqual({
      budget_rupees: 500,
      total_rupees: 2058,
      difference_rupees: 1558,
    });
    expect(preview.body.requires_extra_confirmation).toBe(true);
    expect(preview.body.warnings).toEqual([
      "OVER_BUDGET",
      "REQUIRES_EXTRA_CONFIRMATION",
    ]);
    const confirmationId = preview.body.confirmation_id as string;

    const neither = await placeRequest(user.token, {
      confirmation_id: confirmationId,
    });
    expect(neither.status).toBe(409);
    expect(neither.body.error.code).toBe("EXTRA_CONFIRMATION_REQUIRED");
    expect(neither.body.error.details.missing_acknowledgements).toEqual([
      "extra_confirmation",
      "over_budget_acknowledged",
    ]);
    expect(await confirmationsFor(user.userId)).toEqual([
      { id: confirmationId, consumedAt: null },
    ]);

    const extraOnly = await placeRequest(user.token, {
      confirmation_id: confirmationId,
      extra_confirmation: true,
    });
    expect(extraOnly.status).toBe(409);
    expect(extraOnly.body.error.code).toBe(
      "OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED",
    );
    expect(extraOnly.body.error.details.missing_acknowledgements).toEqual([
      "over_budget_acknowledged",
    ]);

    const budgetOnly = await placeRequest(user.token, {
      confirmation_id: confirmationId,
      over_budget_acknowledged: true,
    });
    expect(budgetOnly.status).toBe(409);
    expect(budgetOnly.body.error.code).toBe("EXTRA_CONFIRMATION_REQUIRED");
    expect(budgetOnly.body.error.details.missing_acknowledgements).toEqual([
      "extra_confirmation",
    ]);
    expect(await confirmationsFor(user.userId)).toEqual([
      { id: confirmationId, consumedAt: null },
    ]);

    const both = await placeRequest(user.token, {
      confirmation_id: confirmationId,
      extra_confirmation: true,
      over_budget_acknowledged: true,
    });
    expect(both.status).toBe(200);
    expect(both.body.order.pricing.total_rupees).toBe(2058);
    expect(both.body.confirmation_consumed).toBe(true);
    const [orderRow] = await db
      .select({
        overBudgetAcknowledged: orders.overBudgetAcknowledged,
        extraConfirmation: orders.extraConfirmation,
      })
      .from(orders)
      .where(eq(orders.id, both.body.order.order_id as string));
    expect(orderRow).toEqual({
      overBudgetAcknowledged: true,
      extraConfirmation: true,
    });
    const confirmations = await confirmationsFor(user.userId);
    expect(confirmations[0]?.consumedAt).not.toBeNull();
  });

  it("allows only one order when the same confirmation is placed concurrently", async () => {
    const user = await createUser();
    await addDefaultDish(user.token);
    const preview = await previewRequest(user.token);
    expect(preview.status).toBe(200);
    const confirmationId = preview.body.confirmation_id as string;

    const responses = await Promise.all([
      placeRequest(user.token, { confirmation_id: confirmationId }),
      placeRequest(user.token, { confirmation_id: confirmationId }),
    ]);
    const statuses = responses
      .map((response) => response.status)
      .sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const failure = responses.find((response) => response.status === 409);
    expect(failure?.body.error.code).toBe("CONFIRMATION_USED");
    expect(await ordersFor(user.userId)).toHaveLength(1);
    const confirmations = await confirmationsFor(user.userId);
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]?.consumedAt).not.toBeNull();
  });

  it("allows only one order when different confirmations for one cart are placed concurrently", async () => {
    const user = await createUser();
    await addDefaultDish(user.token);
    const firstPreview = await previewRequest(user.token);
    expect(firstPreview.status).toBe(200);
    const secondPreview = await previewRequest(user.token);
    expect(secondPreview.status).toBe(200);

    const responses = await Promise.all([
      placeRequest(user.token, {
        confirmation_id: firstPreview.body.confirmation_id,
      }),
      placeRequest(user.token, {
        confirmation_id: secondPreview.body.confirmation_id,
      }),
    ]);
    const statuses = responses
      .map((response) => response.status)
      .sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const failure = responses.find((response) => response.status === 409);
    expect(failure?.body.error.code).toBe("CONFIRMATION_STALE");
    expect(await ordersFor(user.userId)).toHaveLength(1);
    const confirmations = await confirmationsFor(user.userId);
    expect(confirmations).toHaveLength(2);
    expect(
      confirmations.filter((confirmation) => confirmation.consumedAt !== null),
    ).toHaveLength(1);
  });
});
