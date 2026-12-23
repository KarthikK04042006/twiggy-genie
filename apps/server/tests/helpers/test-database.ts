import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { AppDatabase } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

export interface TestDatabaseHandle {
  db: AppDatabase;
  close: () => Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabaseHandle> {
  const client = new PGlite();
  const pgliteDb = drizzle({ client, schema });
  await migrate(pgliteDb, { migrationsFolder });
  return {
    db: pgliteDb as unknown as AppDatabase,
    close: async () => {
      await client.close();
    },
  };
}
