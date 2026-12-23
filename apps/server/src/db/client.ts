import { fileURLToPath } from "node:url";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import type { AppConfig } from "../config/env.js";
import * as schema from "./schema.js";
import {
  describeDatabaseTarget,
  normalizeDatabaseUrl,
  parseDatabaseUrl,
  type DatabaseTarget,
} from "./url.js";

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
  db: AppDatabase;
  target: DatabaseTarget;
  close: () => Promise<void>;
}

const defaultMigrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

export async function connectDatabase(
  databaseUrl: string,
): Promise<DatabaseHandle> {
  parseDatabaseUrl(databaseUrl);
  const pool = new Pool({ connectionString: normalizeDatabaseUrl(databaseUrl) });
  pool.on("error", (error) => {
    const code =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof (error as { code?: unknown }).code === "string"
        ? (error as { code: string }).code
        : "unknown";
    console.error(`Postgres pool error (${code})`);
  });

  return {
    db: drizzle(pool, { schema }),
    target: describeDatabaseTarget(databaseUrl),
    close: async () => {
      await pool.end();
    },
  };
}

export async function runMigrations(
  db: AppDatabase,
  migrationsFolder = defaultMigrationsFolder,
): Promise<void> {
  await migrate(db, { migrationsFolder });
}

export async function createDatabase(
  config: Pick<AppConfig, "databaseUrl">,
  migrationsFolder = defaultMigrationsFolder,
): Promise<DatabaseHandle> {
  const handle = await connectDatabase(config.databaseUrl);
  try {
    await runMigrations(handle.db, migrationsFolder);
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}
