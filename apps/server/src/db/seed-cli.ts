import { loadConfig, loadEnvFileIfPresent } from "../config/env.js";
import { createDatabase } from "./client.js";
import { safeErrorMessage } from "./safe-error.js";
import {
  DatasetValidationError,
  formatDatasetIssue,
  seedDatabase,
} from "./seed.js";

async function main(): Promise<void> {
  loadEnvFileIfPresent();
  const config = loadConfig();
  const handle = await createDatabase(config);
  try {
    console.log(
      `Database: ${handle.target.provider} (host=${handle.target.host}, database=${handle.target.database})`,
    );
    const report = await seedDatabase(handle.db);
    console.log(
      `Validation: restaurants=${report.inputCounts.restaurants}, dishes=${report.inputCounts.dishes}, issues=0`,
    );
    console.log("Tables:");
    for (const row of report.tables) {
      console.log(`  ${row.table}: ${row.rows}`);
    }
    console.log("Per city:");
    for (const row of report.perCity) {
      console.log(
        `  ${row.city}: restaurants=${row.restaurants}, dishes=${row.dishes}`,
      );
    }
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  if (error instanceof DatasetValidationError) {
    console.error(`Seed validation failed: ${error.issues.length} issue(s)`);
    for (const issue of error.issues) {
      console.error(`  - ${formatDatasetIssue(issue)}`);
    }
  } else {
    console.error(`Seed failed: ${safeErrorMessage(error)}`);
  }
  process.exit(1);
});
