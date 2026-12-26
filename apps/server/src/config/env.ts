import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseDatabaseUrl } from "../db/url.js";

export interface RateLimitConfig {
  limit: number;
  windowMs: number;
}

export interface PricingConfig {
  deliveryFeePaise: number;
  gstRateBps: number;
}

export interface SimulatorConfig {
  acceptAfterSeconds: number;
  prepareAfterSeconds: number;
  outForDeliveryAfterSeconds: number;
  deliverAfterSeconds: number;
  tickIntervalMs: number;
}

export interface AppConfig {
  port: number;
  databaseUrl: string;
  tokenPepper: string;
  evalTokenRateLimit: RateLimitConfig;
  appNow: Date | null;
  confirmationTtlSeconds: number;
  pricing: PricingConfig;
  travelSpeedKmh: number;
  simulator: SimulatorConfig;
}

const defaultEnvPath = fileURLToPath(new URL("../../../../.env", import.meta.url));

export function loadEnvFileIfPresent(): void {
  if (existsSync(defaultEnvPath)) {
    process.loadEnvFile(defaultEnvPath);
  }
}

function parseInteger(
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${name} must be an integer`);
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function parsePositiveNumber(
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new Error(`${name} must be a number`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function parseAppNow(raw: string | undefined): Date | null {
  if (raw === undefined || raw.trim() === "") {
    return null;
  }
  const value = new Date(raw.trim());
  if (Number.isNaN(value.getTime())) {
    throw new Error("APP_NOW must be a valid ISO-8601 timestamp");
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const tokenPepper = (env.TOKEN_PEPPER ?? "").trim();
  if (tokenPepper.length < 16) {
    throw new Error("TOKEN_PEPPER must be set to at least 16 characters");
  }

  const databaseUrl = (env.DATABASE_URL ?? "").trim();
  parseDatabaseUrl(databaseUrl);

  const isProduction = env.NODE_ENV?.trim() === "production";

  const simulator: SimulatorConfig = {
    acceptAfterSeconds: parseInteger(
      env.SIM_ACCEPT_AFTER_SECONDS,
      "SIM_ACCEPT_AFTER_SECONDS",
      15,
      0,
      86_400,
    ),
    prepareAfterSeconds: parseInteger(
      env.SIM_PREPARE_AFTER_SECONDS,
      "SIM_PREPARE_AFTER_SECONDS",
      45,
      0,
      86_400,
    ),
    outForDeliveryAfterSeconds: parseInteger(
      env.SIM_OUT_FOR_DELIVERY_AFTER_SECONDS,
      "SIM_OUT_FOR_DELIVERY_AFTER_SECONDS",
      90,
      0,
      86_400,
    ),
    deliverAfterSeconds: parseInteger(
      env.SIM_DELIVER_AFTER_SECONDS,
      "SIM_DELIVER_AFTER_SECONDS",
      180,
      0,
      86_400,
    ),
    tickIntervalMs: parseInteger(
      env.SIM_TICK_INTERVAL_MS,
      "SIM_TICK_INTERVAL_MS",
      5_000,
      0,
      86_400_000,
    ),
  };

  if (
    simulator.acceptAfterSeconds > simulator.prepareAfterSeconds ||
    simulator.prepareAfterSeconds > simulator.outForDeliveryAfterSeconds ||
    simulator.outForDeliveryAfterSeconds > simulator.deliverAfterSeconds
  ) {
    throw new Error(
      "SIM_*_AFTER_SECONDS timings must be nondecreasing from accept to deliver",
    );
  }

  return {
    port: parseInteger(env.PORT, "PORT", 3001, 1, 65535),
    databaseUrl,
    tokenPepper,
    evalTokenRateLimit: {
      limit: parseInteger(
        env.EVAL_TOKEN_RATE_LIMIT,
        "EVAL_TOKEN_RATE_LIMIT",
        600,
        1,
        1_000_000,
      ),
      windowMs: parseInteger(
        env.EVAL_TOKEN_RATE_WINDOW_MS,
        "EVAL_TOKEN_RATE_WINDOW_MS",
        60_000,
        1,
        86_400_000,
      ),
    },
    appNow: isProduction ? null : parseAppNow(env.APP_NOW),
    confirmationTtlSeconds: parseInteger(
      env.CONFIRMATION_TTL_SECONDS,
      "CONFIRMATION_TTL_SECONDS",
      300,
      1,
      86_400,
    ),
    pricing: {
      deliveryFeePaise: parseInteger(
        env.DELIVERY_FEE_PAISE,
        "DELIVERY_FEE_PAISE",
        0,
        0,
        10_000_000,
      ),
      gstRateBps: parseInteger(
        env.GST_RATE_BPS,
        "GST_RATE_BPS",
        0,
        0,
        10_000,
      ),
    },
    travelSpeedKmh: parsePositiveNumber(
      env.TRAVEL_SPEED_KMH,
      "TRAVEL_SPEED_KMH",
      20,
      0.1,
      1_000,
    ),
    simulator,
  };
}
