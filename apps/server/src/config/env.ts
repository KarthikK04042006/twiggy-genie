import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseDatabaseUrl } from "../db/url.js";

export interface RateLimitConfig {
  limit: number;
  windowMs: number;
}

export interface AppConfig {
  port: number;
  databaseUrl: string;
  tokenPepper: string;
  evalTokenRateLimit: RateLimitConfig;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const tokenPepper = (env.TOKEN_PEPPER ?? "").trim();
  if (tokenPepper.length < 16) {
    throw new Error("TOKEN_PEPPER must be set to at least 16 characters");
  }

  const databaseUrl = (env.DATABASE_URL ?? "").trim();
  parseDatabaseUrl(databaseUrl);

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
  };
}
