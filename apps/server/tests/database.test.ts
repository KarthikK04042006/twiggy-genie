import { describe, expect, it } from "vitest";
import {
  describeDatabaseTarget,
  normalizeDatabaseUrl,
  parseDatabaseUrl,
} from "../src/db/url.js";

describe("database URL helpers", () => {
  it("requires a valid postgresql URL with host and database", () => {
    expect(() => parseDatabaseUrl(undefined)).toThrow(/required/);
    expect(() => parseDatabaseUrl("   ")).toThrow(/required/);
    expect(() => parseDatabaseUrl("not a url")).toThrow(/valid postgresql/);
    expect(() =>
      parseDatabaseUrl("mysql://user@example.invalid/testdb"),
    ).toThrow(/protocol/);
    expect(() => parseDatabaseUrl("postgresql:///testdb")).toThrow(/host/);
    expect(() => parseDatabaseUrl("postgresql://user@example.invalid")).toThrow(
      /database name/,
    );
  });

  it("normalizes Neon SSL settings without exposing credentials", () => {
    const neonUrl =
      "postgresql://user:super-secret@ep-test.us-east-2.aws.neon.tech/neondb";
    const normalized = normalizeDatabaseUrl(neonUrl);
    const normalizedUrl = new URL(normalized);
    expect(normalizedUrl.searchParams.get("sslmode")).toBe("verify-full");

    const requireUrl =
      "postgresql://user:super-secret@db.example.invalid/testdb?sslmode=require";
    expect(
      new URL(normalizeDatabaseUrl(requireUrl)).searchParams.get("sslmode"),
    ).toBe("verify-full");

    const compatUrl =
      "postgresql://user:super-secret@ep-test.us-east-2.aws.neon.tech/neondb?sslmode=require&uselibpqcompat=true";
    expect(normalizeDatabaseUrl(compatUrl)).toContain("sslmode=require");
  });

  it("describes only the provider, host, and database name", () => {
    const target = describeDatabaseTarget(
      "postgresql://user:super-secret@ep-test.us-east-2.aws.neon.tech/neondb?sslmode=verify-full",
    );
    expect(target).toEqual({
      provider: "neon",
      host: "ep-test.us-east-2.aws.neon.tech",
      database: "neondb",
    });
    expect(JSON.stringify(target)).not.toContain("super-secret");
    expect(JSON.stringify(target)).not.toContain("user");
  });
});
