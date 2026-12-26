import { randomUUID } from "node:crypto";
import { CITY_DEFAULTS, type EvalTokenInput, type SignupInput } from "@twiggy/shared";
import { eq } from "drizzle-orm";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { hashOpaqueToken } from "../src/auth/tokens.js";
import type { AppConfig } from "../src/config/env.js";
import type { AppDatabase } from "../src/db/client.js";
import { seedCityDefaults } from "../src/db/seed.js";
import { addresses, authTokens, profiles, users } from "../src/db/schema.js";
import {
  createTestDatabase,
  type TestDatabaseHandle,
} from "./helpers/test-database.js";

const TEST_PEPPER = "test-pepper-0123456789abcdef";

const baseConfig: AppConfig = {
  port: 0,
  databaseUrl: "postgresql://test.invalid/testdb",
  tokenPepper: TEST_PEPPER,
  evalTokenRateLimit: { limit: 600, windowMs: 60_000 },
  appNow: new Date("2026-12-24T19:00:00+05:30"),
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
let app: Express;

function makeSignupBody(overrides: Partial<SignupInput> = {}): SignupInput {
  const suffix = randomUUID();
  return {
    email: `user-${suffix}@example.com`,
    password: "correct horse battery",
    name: "Test User",
    diet: "veg",
    allergens: [],
    address: {
      line1: `12 Test Street ${suffix}`,
      city: "Pune",
    },
    budget: 750,
    ...overrides,
  };
}

async function signupUser(overrides: Partial<SignupInput> = {}) {
  const body = makeSignupBody(overrides);
  const response = await request(app).post("/api/auth/signup").send(body);
  expect(response.status).toBe(201);
  return {
    body,
    response,
    token: response.body.token as string,
    userId: response.body.user.id as string,
  };
}

beforeAll(async () => {
  handle = await createTestDatabase();
  db = handle.db;
  await seedCityDefaults(db);
  app = createApp({ db, config: baseConfig });
});

afterAll(async () => {
  await handle.close();
});

describe("auth and profile", () => {
  it("signs up, hashes password and token, and returns a safe profile", async () => {
    const email = `Alice-${randomUUID()}@Example.com`;
    const body: SignupInput = {
      email,
      password: "correct horse battery",
      name: "Alice",
      diet: "veg",
      allergens: [" Peanut ", "peanut"],
      address: { line1: "12 Main Road", city: "Pune" },
      budget: 750,
    };

    const response = await request(app).post("/api/auth/signup").send(body);
    expect(response.status).toBe(201);
    expect(response.body.token).toEqual(expect.any(String));
    expect(response.body.token.length).toBeGreaterThanOrEqual(40);
    expect(response.body.user.email).toBe(email.toLowerCase());
    expect(response.body.profile).toEqual({
      diet: "veg",
      allergens: ["peanut"],
      default_budget_rupees: 750,
    });
    expect(response.body.address).toMatchObject({
      label: "default",
      line1: "12 Main Road",
      city: "Pune",
      lat: CITY_DEFAULTS.Pune.lat,
      lng: CITY_DEFAULTS.Pune.lng,
      is_default: true,
    });

    const [userRow] = await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, response.body.user.id))
      .limit(1);
    expect(userRow?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(userRow?.passwordHash).not.toContain(body.password);

    const [tokenRow] = await db
      .select({ tokenHash: authTokens.tokenHash, kind: authTokens.kind })
      .from(authTokens)
      .where(eq(authTokens.userId, response.body.user.id))
      .limit(1);
    expect(tokenRow?.tokenHash).toBe(
      hashOpaqueToken(response.body.token, TEST_PEPPER),
    );
    expect(tokenRow?.tokenHash).not.toBe(response.body.token);
    expect(tokenRow?.kind).toBe("rest");

    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain("password");
    expect(serialized).not.toContain(userRow?.passwordHash ?? "unreachable");
    expect(serialized).not.toContain(tokenRow?.tokenHash ?? "unreachable");
  });

  it("logs in with correct credentials and uses the same generic error for bad credentials", async () => {
    const { body } = await signupUser();

    const loginResponse = await request(app).post("/api/auth/login").send({
      email: `  ${body.email.toUpperCase()} `,
      password: body.password,
    });
    expect(loginResponse.status).toBe(200);
    expect(loginResponse.body.token).toEqual(expect.any(String));
    expect(loginResponse.body.user.email).toBe(body.email);

    const meResponse = await request(app)
      .get("/api/me")
      .set("Authorization", `Bearer ${loginResponse.body.token}`);
    expect(meResponse.status).toBe(200);
    expect(meResponse.body.user.email).toBe(body.email);

    const wrongPassword = await request(app).post("/api/auth/login").send({
      email: body.email,
      password: "wrong password",
    });
    const unknownEmail = await request(app).post("/api/auth/login").send({
      email: `missing-${randomUUID()}@example.com`,
      password: body.password,
    });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
    expect(wrongPassword.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("rejects duplicate signup, invalid input, and extra user_id fields", async () => {
    const { body } = await signupUser();
    const duplicate = await request(app)
      .post("/api/auth/signup")
      .send(makeSignupBody({ email: body.email }));
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("EMAIL_TAKEN");

    const invalidBodies: object[] = [
      { ...makeSignupBody(), email: "not-an-email" },
      { ...makeSignupBody(), password: "short" },
      { ...makeSignupBody(), diet: "keto" },
      { ...makeSignupBody(), allergens: [""] },
      { ...makeSignupBody(), budget: 0 },
      { ...makeSignupBody(), budget: 12.5 },
      { ...makeSignupBody(), budget: "500" },
      {
        ...makeSignupBody(),
        address: { line1: "1 Road", city: "Pune", lat: 18.5 },
      },
      { ...makeSignupBody(), user_id: randomUUID() },
      {
        ...makeSignupBody(),
        address: { line1: "1 Road", city: "Pune", user_id: randomUUID() },
      },
    ];

    for (const invalid of invalidBodies) {
      const response = await request(app).post("/api/auth/signup").send(invalid);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(Array.isArray(response.body.error.details)).toBe(true);
    }

    const badJson = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email":');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe("INVALID_JSON");
  });

  it("rejects missing, malformed, wrong, expired, and revoked tokens", async () => {
    const missing = await request(app).get("/api/me");
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe("UNAUTHORIZED");

    const basic = await request(app).get("/api/me").set("Authorization", "Basic abc");
    expect(basic.status).toBe(401);

    const wrong = await request(app)
      .get("/api/me")
      .set("Authorization", "Bearer definitely-not-a-real-token");
    expect(wrong.status).toBe(401);
    expect(JSON.stringify(wrong.body)).not.toContain("definitely-not-a-real-token");

    const token = "A".repeat(600);
    const longToken = await request(app)
      .get("/api/me")
      .set("Authorization", `Bearer ${token}`);
    expect(longToken.status).toBe(401);
    expect(JSON.stringify(longToken.body)).not.toContain(token);

    const { token: userToken, userId } = await signupUser();
    const tokenHash = hashOpaqueToken(userToken, TEST_PEPPER);
    const [tokenRow] = await db
      .select({ id: authTokens.id })
      .from(authTokens)
      .where(eq(authTokens.tokenHash, tokenHash))
      .limit(1);
    expect(tokenRow).toBeDefined();

    await db
      .update(authTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(authTokens.id, tokenRow!.id));
    const expired = await request(app)
      .get("/api/me")
      .set("Authorization", `Bearer ${userToken}`);
    expect(expired.status).toBe(401);

    await db
      .update(authTokens)
      .set({ expiresAt: null, revokedAt: new Date() })
      .where(eq(authTokens.id, tokenRow!.id));
    const revoked = await request(app)
      .get("/api/me")
      .set("Authorization", `Bearer ${userToken}`);
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.code).toBe("UNAUTHORIZED");

    const [userRow] = await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    expect(JSON.stringify(revoked.body)).not.toContain(userRow?.passwordHash ?? "unreachable");
  });

  it("prevents user A from reading or changing user B's data", async () => {
    const userA = await signupUser({ name: "Alice" });
    const userB = await signupUser({ name: "Bob" });

    const beforeB = await request(app)
      .get("/api/me")
      .set("Authorization", `Bearer ${userB.token}`);
    expect(beforeB.status).toBe(200);
    expect(beforeB.body.user.id).toBe(userB.userId);

    const attemptWithOtherId = await request(app)
      .patch("/api/me")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ name: "Mallory", user_id: userB.userId });
    expect(attemptWithOtherId.status).toBe(400);
    expect(attemptWithOtherId.body.error.code).toBe("VALIDATION_ERROR");

    const updateA = await request(app)
      .patch("/api/me")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({
        name: "Alice Updated",
        diet: "jain",
        allergens: ["fish"],
        budget: 900,
        address: { city: "Delhi" },
      });
    expect(updateA.status).toBe(200);
    expect(updateA.body.user.id).toBe(userA.userId);

    const afterB = await request(app)
      .get("/api/me")
      .set("Authorization", `Bearer ${userB.token}`);
    expect(afterB.status).toBe(200);
    expect(afterB.body).toEqual(beforeB.body);
    expect(afterB.body.user.name).toBe("Bob");
    expect(afterB.body.profile).toEqual({
      diet: "veg",
      allergens: [],
      default_budget_rupees: 750,
    });

    const [bProfile] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userB.userId))
      .limit(1);
    const [bAddress] = await db
      .select()
      .from(addresses)
      .where(eq(addresses.userId, userB.userId))
      .limit(1);
    expect(bProfile?.diet).toBe("veg");
    expect(bAddress?.city).toBe("Pune");
  });

  it("updates profile fields and recomputes default coordinates when city changes", async () => {
    const { token } = await signupUser({ budget: undefined });

    const getInitial = await request(app)
      .get("/api/me")
      .set("Authorization", `Bearer ${token}`);
    expect(getInitial.status).toBe(200);
    expect(getInitial.body.profile.default_budget_rupees).toBe(500);
    expect(getInitial.body.address.city).toBe("Pune");

    const patchNameAndFields = await request(app)
      .patch("/api/me")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "Updated Name",
        diet: "eggetarian",
        allergens: ["dairy", "egg"],
        budget: 1000,
        address: { line1: "99 New Street" },
      });
    expect(patchNameAndFields.status).toBe(200);
    expect(patchNameAndFields.body.user.name).toBe("Updated Name");
    expect(patchNameAndFields.body.profile).toEqual({
      diet: "eggetarian",
      allergens: ["dairy", "egg"],
      default_budget_rupees: 1000,
    });
    expect(patchNameAndFields.body.address).toMatchObject({
      line1: "99 New Street",
      city: "Pune",
      lat: CITY_DEFAULTS.Pune.lat,
      lng: CITY_DEFAULTS.Pune.lng,
    });

    const patchCity = await request(app)
      .patch("/api/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ address: { city: "Mumbai" } });
    expect(patchCity.status).toBe(200);
    expect(patchCity.body.address).toMatchObject({
      line1: "99 New Street",
      city: "Mumbai",
      lat: CITY_DEFAULTS.Mumbai.lat,
      lng: CITY_DEFAULTS.Mumbai.lng,
    });

    const patchCoords = await request(app)
      .patch("/api/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ address: { lat: 19.1, lng: 72.9 } });
    expect(patchCoords.status).toBe(200);
    expect(patchCoords.body.address).toMatchObject({
      city: "Mumbai",
      lat: 19.1,
      lng: 72.9,
    });

    const patchCityAndCoords = await request(app)
      .patch("/api/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ address: { city: "Pune", lat: 18.6, lng: 73.9 } });
    expect(patchCityAndCoords.status).toBe(200);
    expect(patchCityAndCoords.body.address).toMatchObject({
      city: "Pune",
      lat: 18.6,
      lng: 73.9,
    });

    const clearAllergens = await request(app)
      .patch("/api/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ allergens: [] });
    expect(clearAllergens.status).toBe(200);
    expect(clearAllergens.body.profile.allergens).toEqual([]);

    const invalidPatches: object[] = [
      {},
      { user_id: randomUUID() },
      { password: "new password" },
      { address: {} },
      { address: { lat: 18.5 } },
      { budget: -1 },
      { allergens: [""] },
    ];
    for (const invalid of invalidPatches) {
      const response = await request(app)
        .patch("/api/me")
        .set("Authorization", `Bearer ${token}`)
        .send(invalid);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("creates a fresh eval user on every token request and returns only the token", async () => {
    const input: EvalTokenInput = {
      diet: "jain",
      allergens: [" Fish ", "dairy", "dairy"],
      city: "Hyderabad",
      budget: 1200,
    };

    const first = await request(app).post("/api/eval/token").send(input);
    expect(first.status).toBe(201);
    expect(Object.keys(first.body)).toEqual(["token"]);
    expect(first.body.token).toEqual(expect.any(String));

    const firstMe = await request(app)
      .get("/api/me")
      .set("Authorization", `Bearer ${first.body.token}`);
    expect(firstMe.status).toBe(200);
    expect(firstMe.body.user.email).toMatch(/^eval\+.+@twiggy\.local$/);
    expect(firstMe.body.user.name).toBe("Eval User");
    expect(firstMe.body.profile).toEqual({
      diet: "jain",
      allergens: ["fish", "dairy"],
      default_budget_rupees: 1200,
    });
    expect(firstMe.body.address).toMatchObject({
      label: "eval",
      city: "Hyderabad",
      lat: CITY_DEFAULTS.Hyderabad.lat,
      lng: CITY_DEFAULTS.Hyderabad.lng,
      is_default: true,
    });

    const second = await request(app).post("/api/eval/token").send({
      diet: "nonveg",
      allergens: [],
      city: "Chennai",
    });
    expect(second.status).toBe(201);
    expect(Object.keys(second.body)).toEqual(["token"]);
    expect(second.body.token).not.toBe(first.body.token);

    const secondMe = await request(app)
      .get("/api/me")
      .set("Authorization", `Bearer ${second.body.token}`);
    expect(secondMe.status).toBe(200);
    expect(secondMe.body.user.id).not.toBe(firstMe.body.user.id);
    expect(secondMe.body.profile.default_budget_rupees).toBe(500);
    expect(secondMe.body.address.city).toBe("Chennai");

    const [firstTokenRow] = await db
      .select({ kind: authTokens.kind, tokenHash: authTokens.tokenHash })
      .from(authTokens)
      .where(eq(authTokens.tokenHash, hashOpaqueToken(first.body.token, TEST_PEPPER)))
      .limit(1);
    expect(firstTokenRow?.kind).toBe("eval");
    expect(firstTokenRow?.tokenHash).not.toBe(first.body.token);
  });

  it("rejects invalid eval token requests without creating users", async () => {
    const countBeforeRows = await db.select({ id: users.id }).from(users);
    const countBefore = countBeforeRows.length;

    const invalidBodies: object[] = [
      { diet: "veg", city: "Hyderabad" },
      { diet: "keto", allergens: [], city: "Hyderabad" },
      { diet: "veg", allergens: [], city: "Atlantis" },
      { diet: "veg", allergens: [], city: "Hyderabad", budget: 0 },
      { diet: "veg", allergens: [], city: "Hyderabad", budget: 1.5 },
      { diet: "veg", allergens: [], city: "Hyderabad", budget: "100" },
      { diet: "veg", allergens: [""], city: "Hyderabad" },
      { diet: "veg", allergens: "dairy", city: "Hyderabad" },
      {
        diet: "veg",
        allergens: [],
        city: "Hyderabad",
        user_id: randomUUID(),
      },
      [],
    ];

    for (const invalid of invalidBodies) {
      const response = await request(app).post("/api/eval/token").send(invalid);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }

    const countAfterRows = await db.select({ id: users.id }).from(users);
    expect(countAfterRows.length).toBe(countBefore);
  });

  it("rate limits eval tokens and still allows an automated run of 45 calls", async () => {
    const limitedApp = createApp({
      db,
      config: {
        ...baseConfig,
        evalTokenRateLimit: { limit: 2, windowMs: 60_000 },
      },
    });
    const payload = { diet: "veg", allergens: [], city: "Pune" };

    const first = await request(limitedApp).post("/api/eval/token").send(payload);
    const second = await request(limitedApp).post("/api/eval/token").send(payload);
    const third = await request(limitedApp).post("/api/eval/token").send(payload);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe("RATE_LIMITED");
    expect(third.headers["ratelimit-limit"]).toBe("2");
    expect(third.headers["retry-after"]).toBeDefined();

    const tokens = new Set<string>();
    for (let i = 0; i < 45; i += 1) {
      const response = await request(app)
        .post("/api/eval/token")
        .send({ ...payload, allergens: ["fish"] });
      expect(response.status).toBe(201);
      tokens.add(response.body.token as string);
    }
    expect(tokens.size).toBe(45);
  });

  it("returns structured errors for unknown routes", async () => {
    const response = await request(app).get("/does-not-exist");
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("NOT_FOUND");
  });
});

describe("config", () => {
  it("requires DATABASE_URL, a strong token pepper, and uses safe defaults", async () => {
    const { loadConfig } = await import("../src/config/env.js");
    const validEnv = {
      TOKEN_PEPPER: "abcdefghijklmnop",
      DATABASE_URL: "postgresql://user@example.invalid/testdb?sslmode=verify-full",
    };

    expect(() => loadConfig({})).toThrow(/TOKEN_PEPPER/);
    expect(() => loadConfig({ TOKEN_PEPPER: "short" })).toThrow(/TOKEN_PEPPER/);
    expect(() =>
      loadConfig({ TOKEN_PEPPER: "abcdefghijklmnop" }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      loadConfig({ ...validEnv, DATABASE_URL: "  " }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      loadConfig({ ...validEnv, DATABASE_URL: "mysql://user@example.invalid/db" }),
    ).toThrow(/DATABASE_URL/);

    const config = loadConfig(validEnv);
    expect(config.port).toBe(3001);
    expect(config.databaseUrl).toBe(validEnv.DATABASE_URL);
    expect(config.evalTokenRateLimit).toEqual({
      limit: 600,
      windowMs: 60_000,
    });
    expect(config.evalTokenRateLimit.limit).toBeGreaterThanOrEqual(40);
    expect(config.appNow).toBeNull();
    expect(config.confirmationTtlSeconds).toBe(300);
    expect(config.pricing).toEqual({ deliveryFeePaise: 0, gstRateBps: 0 });
    expect(config.travelSpeedKmh).toBe(20);
    expect(config.simulator).toEqual({
      acceptAfterSeconds: 15,
      prepareAfterSeconds: 45,
      outForDeliveryAfterSeconds: 90,
      deliverAfterSeconds: 180,
      tickIntervalMs: 5_000,
    });

    expect(() =>
      loadConfig({ ...validEnv, PORT: "70000" }),
    ).toThrow(/PORT/);
    expect(() =>
      loadConfig({
        ...validEnv,
        EVAL_TOKEN_RATE_LIMIT: "0",
      }),
    ).toThrow(/EVAL_TOKEN_RATE_LIMIT/);
    expect(() =>
      loadConfig({ ...validEnv, APP_NOW: "not-a-date" }),
    ).toThrow(/APP_NOW/);
    expect(() =>
      loadConfig({
        ...validEnv,
        SIM_ACCEPT_AFTER_SECONDS: "60",
        SIM_PREPARE_AFTER_SECONDS: "45",
      }),
    ).toThrow(/nondecreasing/);
    expect(() =>
      loadConfig({ ...validEnv, TRAVEL_SPEED_KMH: "0" }),
    ).toThrow(/TRAVEL_SPEED_KMH/);

    expect(
      loadConfig({
        ...validEnv,
        NODE_ENV: "production",
        APP_NOW: "2026-12-24T19:00:00+05:30",
      }).appNow,
    ).toBeNull();
    expect(
      loadConfig({
        ...validEnv,
        NODE_ENV: "production",
        APP_NOW: "not-a-date",
      }).appNow,
    ).toBeNull();
    expect(
      loadConfig({
        ...validEnv,
        NODE_ENV: "development",
        APP_NOW: "2026-12-24T19:00:00+05:30",
      }).appNow?.toISOString(),
    ).toBe("2026-12-24T13:30:00.000Z");
  });
});
