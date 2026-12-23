import { createApp } from "./app.js";
import { loadConfig, loadEnvFileIfPresent } from "./config/env.js";
import { createDatabase } from "./db/client.js";
import { seedCityDefaults } from "./db/seed.js";

async function main(): Promise<void> {
  loadEnvFileIfPresent();
  const config = loadConfig();
  const database = await createDatabase(config);
  await seedCityDefaults(database.db);

  const app = createApp({ db: database.db, config });
  const server = app.listen(config.port, () => {
    console.log(
      `Twiggy server listening on http://localhost:${config.port} (${database.target.provider})`,
    );
  });

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    server.close(() => {
      void database.close().finally(() => {
        process.exit(0);
      });
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown startup error";
  console.error(`Failed to start server: ${message}`);
  process.exit(1);
});
