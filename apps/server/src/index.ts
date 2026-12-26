import { createApp } from "./app.js";
import { loadConfig, loadEnvFileIfPresent } from "./config/env.js";
import { createDatabase } from "./db/client.js";
import { seedCityDefaults } from "./db/seed.js";
import { createClock } from "./domain/clock.js";
import { tickSimulator } from "./services/simulator-service.js";

async function main(): Promise<void> {
  loadEnvFileIfPresent();
  if (
    process.env.NODE_ENV?.trim() === "production" &&
    (process.env.APP_NOW?.trim() ?? "") !== ""
  ) {
    console.warn("Ignoring APP_NOW in production; using system clock");
  }
  const config = loadConfig();
  const database = await createDatabase(config);
  await seedCityDefaults(database.db);

  const clock = createClock(config.appNow);
  const commerceDeps = { db: database.db, config, clock };
  const app = createApp({ db: database.db, config, clock });
  const server = app.listen(config.port, () => {
    console.log(
      `Twiggy server listening on http://localhost:${config.port} (${database.target.provider})`,
    );
  });

  const runSimulatorTick = async (): Promise<void> => {
    try {
      await tickSimulator(commerceDeps);
    } catch {
      console.error("Order simulator tick failed");
    }
  };

  let simulatorTimer: NodeJS.Timeout | null = null;
  if (config.simulator.tickIntervalMs > 0) {
    void runSimulatorTick();
    simulatorTimer = setInterval(() => {
      void runSimulatorTick();
    }, config.simulator.tickIntervalMs);
    simulatorTimer.unref();
  }

  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    if (simulatorTimer) {
      clearInterval(simulatorTimer);
      simulatorTimer = null;
    }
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
