export interface DatabaseTarget {
  provider: "neon" | "postgres";
  host: string;
  database: string;
}

export function parseDatabaseUrl(databaseUrl: string | undefined): URL {
  const raw = (databaseUrl ?? "").trim();
  if (raw.length === 0) {
    throw new Error("DATABASE_URL is required");
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("DATABASE_URL must be a valid postgresql:// connection string");
  }

  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new Error("DATABASE_URL must use the postgresql:// protocol");
  }
  if (url.hostname.length === 0) {
    throw new Error("DATABASE_URL must include a host");
  }
  if (url.pathname.length <= 1) {
    throw new Error("DATABASE_URL must include a database name");
  }

  return url;
}

export function normalizeDatabaseUrl(databaseUrl: string): string {
  const url = parseDatabaseUrl(databaseUrl);
  const isNeon = url.hostname.endsWith(".neon.tech");
  const sslMode = url.searchParams.get("sslmode");
  const libpqCompat = url.searchParams.get("uselibpqcompat") === "true";

  if (!libpqCompat && (sslMode === "require" || (isNeon && sslMode === null))) {
    url.searchParams.set("sslmode", "verify-full");
  }

  return url.toString();
}

export function describeDatabaseTarget(databaseUrl: string): DatabaseTarget {
  const url = parseDatabaseUrl(databaseUrl);
  return {
    provider: url.hostname.endsWith(".neon.tech") ? "neon" : "postgres",
    host: url.hostname,
    database: decodeURIComponent(url.pathname.replace(/^\//, "")),
  };
}
