import { sql } from "drizzle-orm";
import { loadConfig, loadEnvFileIfPresent } from "../config/env.js";
import {
  connectDatabase,
  runMigrations,
  type AppDatabase,
} from "./client.js";
import { safeErrorMessage } from "./safe-error.js";

async function readMigrationCount(db: AppDatabase): Promise<number> {
  const result = (await db.execute(
    sql.raw('select count(*)::int as count from "drizzle"."__drizzle_migrations"'),
  )) as unknown as { rows?: Array<{ count?: unknown }> };
  return Number(result.rows?.[0]?.count ?? 0);
}

async function readMigrationCountIfExists(db: AppDatabase): Promise<number> {
  try {
    return await readMigrationCount(db);
  } catch {
    return 0;
  }
}

async function main(): Promise<void> {
  loadEnvFileIfPresent();
  const config = loadConfig();
  const handle = await connectDatabase(config.databaseUrl);
  try {
    const before = await readMigrationCountIfExists(handle.db);
    await runMigrations(handle.db);
    const after = await readMigrationCount(handle.db);
    console.log(
      `Database: ${handle.target.provider} (host=${handle.target.host}, database=${handle.target.database})`,
    );
    console.log(`Migrations applied this run: ${after - before}`);
    console.log(`Total applied migrations: ${after}`);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(`Migration failed: ${safeErrorMessage(error)}`);
  process.exit(1);
});
