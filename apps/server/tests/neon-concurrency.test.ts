import { eq } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig, loadEnvFileIfPresent } from "../src/config/env.js";
import { connectDatabase } from "../src/db/client.js";
import { orderConfirmations, orders } from "../src/db/schema.js";
import type { Clock } from "../src/domain/clock.js";

const describeNeon =
  process.env.RUN_NEON_CONCURRENCY === "1" ? describe : describe.skip;
const EVENING = new Date("2026-12-24T19:00:00+05:30");

function fixedClock(now: Date): Clock {
  return { now: () => new Date(now.getTime()) };
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

interface NeonTestUser {
  token: string;
  userId: string;
}

async function createEvalUser(app: Express): Promise<NeonTestUser> {
  const response = await request(app).post("/api/eval/token").send({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    budget: 1_000,
  });
  expect(response.status).toBe(201);
  const token = response.body.token as string;
  const me = await request(app).get("/api/me").set(auth(token));
  expect(me.status).toBe(200);
  return { token, userId: me.body.user.id as string };
}

async function addDefaultDish(app: Express, token: string): Promise<void> {
  const response = await request(app)
    .post("/api/cart/items")
    .set(auth(token))
    .send({ dish_id: "D0001", quantity: 1 });
  expect(response.status).toBe(200);
}

async function preview(app: Express, token: string): Promise<string> {
  const response = await request(app)
    .post("/api/orders/preview")
    .set(auth(token))
    .send({});
  expect(response.status).toBe(200);
  return response.body.confirmation_id as string;
}

async function place(app: Express, token: string, confirmationId: string) {
  return request(app)
    .post("/api/orders")
    .set(auth(token))
    .send({ confirmation_id: confirmationId });
}

async function orderCount(app: Express, token: string): Promise<number> {
  const response = await request(app).get("/api/orders").set(auth(token));
  expect(response.status).toBe(200);
  return (response.body.orders as unknown[]).length;
}

describeNeon("real Neon confirmation concurrency", () => {
  it(
    "allows one order for a shared confirmation and one for competing confirmations",
    async () => {
      loadEnvFileIfPresent();
      const config = loadConfig();
      const handle = await connectDatabase(config.databaseUrl);
      try {
        const app = createApp({
          db: handle.db,
          config,
          clock: fixedClock(EVENING),
        });

        const sameConfirmationUser = await createEvalUser(app);
        await addDefaultDish(app, sameConfirmationUser.token);
        const sharedConfirmation = await preview(app, sameConfirmationUser.token);
        const sameResponses = await Promise.all([
          place(app, sameConfirmationUser.token, sharedConfirmation),
          place(app, sameConfirmationUser.token, sharedConfirmation),
        ]);
        expect(
          sameResponses
            .map((response) => response.status)
            .sort((a, b) => a - b),
        ).toEqual([200, 409]);
        const sharedFailure = sameResponses.find(
          (response) => response.status === 409,
        );
        expect(sharedFailure?.body.error.code).toBe("CONFIRMATION_USED");
        expect(await orderCount(app, sameConfirmationUser.token)).toBe(1);
        const sameOrderRows = await handle.db
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.userId, sameConfirmationUser.userId));
        expect(sameOrderRows).toHaveLength(1);
        const sameConfirmationRows = await handle.db
          .select({
            id: orderConfirmations.id,
            consumedAt: orderConfirmations.consumedAt,
          })
          .from(orderConfirmations)
          .where(eq(orderConfirmations.userId, sameConfirmationUser.userId));
        expect(sameConfirmationRows).toHaveLength(1);
        expect(sameConfirmationRows[0]?.consumedAt).not.toBeNull();

        const competingUser = await createEvalUser(app);
        await addDefaultDish(app, competingUser.token);
        const firstConfirmation = await preview(app, competingUser.token);
        const secondConfirmation = await preview(app, competingUser.token);
        const competingResponses = await Promise.all([
          place(app, competingUser.token, firstConfirmation),
          place(app, competingUser.token, secondConfirmation),
        ]);
        expect(
          competingResponses
            .map((response) => response.status)
            .sort((a, b) => a - b),
        ).toEqual([200, 409]);
        const competingFailure = competingResponses.find(
          (response) => response.status === 409,
        );
        expect(competingFailure?.body.error.code).toBe("CONFIRMATION_STALE");
        expect(await orderCount(app, competingUser.token)).toBe(1);
        const competingOrderRows = await handle.db
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.userId, competingUser.userId));
        expect(competingOrderRows).toHaveLength(1);
        const competingConfirmationRows = await handle.db
          .select({
            id: orderConfirmations.id,
            consumedAt: orderConfirmations.consumedAt,
          })
          .from(orderConfirmations)
          .where(eq(orderConfirmations.userId, competingUser.userId));
        expect(competingConfirmationRows).toHaveLength(2);
        expect(
          competingConfirmationRows.filter(
            (confirmation) => confirmation.consumedAt !== null,
          ),
        ).toHaveLength(1);
      } finally {
        await handle.close();
      }
    },
    60_000,
  );
});
