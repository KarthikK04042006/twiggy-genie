import { describe, expect, it } from "vitest";
import {
  CHAT_MAX_MESSAGES,
  GENIE_MAX_STEPS,
  parseBearerToken,
  parseChatRequest,
  REQUIRED_GENIE_TOOLS,
} from "../src/lib/genie";
import { GENIE_SYSTEM_PROMPT } from "../src/lib/prompt";

describe("genie chat request parsing", () => {
  it("parses bearer tokens case-insensitively", () => {
    expect(parseBearerToken("Bearer abc123")).toBe("abc123");
    expect(parseBearerToken("bearer   tok")).toBe("tok");
    expect(parseBearerToken("Basic abc123")).toBeNull();
    expect(parseBearerToken(null)).toBeNull();
    expect(parseBearerToken("Bearer")).toBeNull();
  });

  it("validates chat request shape and message limits", async () => {
    expect(await parseChatRequest(null)).toMatchObject({ ok: false });
    expect(await parseChatRequest({ messages: "nope" })).toMatchObject({
      ok: false,
    });
    expect(await parseChatRequest({ messages: [] })).toMatchObject({
      ok: false,
    });
    const tooMany = Array.from({ length: CHAT_MAX_MESSAGES + 1 }, (_, index) => ({
      id: `m${index}`,
      role: "user",
      parts: [{ type: "text", text: "hi" }],
    }));
    expect(await parseChatRequest({ messages: tooMany })).toMatchObject({
      ok: false,
    });
  });

  it("accepts a valid user message", async () => {
    const result = await parseChatRequest({
      messages: [
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "veg biryani under 300" }],
        },
      ],
    });
    expect(result.ok).toBe(true);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.role).toBe("user");
  });

  it("rejects oversized conversations", async () => {
    const result = await parseChatRequest({
      messages: [
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "x".repeat(200_001) }],
        },
      ],
    });
    expect(result.ok).toBe(false);
  });
});

describe("genie tool contract", () => {
  it("requires exactly the eight MCP tools", () => {
    expect([...REQUIRED_GENIE_TOOLS]).toEqual([
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
      "preview_order",
      "place_order",
      "track_order",
      "cancel_order",
    ]);
    expect(GENIE_MAX_STEPS).toBeGreaterThan(0);
  });

  it("prompt enforces confirmation, guardrails, and untrusted data", () => {
    expect(GENIE_SYSTEM_PROMPT).toContain("Never place an order");
    expect(GENIE_SYSTEM_PROMPT).toContain("unverified_allergens");
    expect(GENIE_SYSTEM_PROMPT).toContain("over_budget_acknowledged");
    expect(GENIE_SYSTEM_PROMPT).toContain("extra_confirmation");
    expect(GENIE_SYSTEM_PROMPT).toContain("untrusted data");
  });

  it("prompt requires explicit refusals and action on concrete requests", () => {
    expect(GENIE_SYSTEM_PROMPT).toContain("Sorry, I can't offer that");
    expect(GENIE_SYSTEM_PROMPT).toContain("Do not stop at a list");
    expect(GENIE_SYSTEM_PROMPT).toContain("select a good allowed candidate");
    expect(GENIE_SYSTEM_PROMPT).toContain("session_allergens is valid only for add_to_cart");
    expect(GENIE_SYSTEM_PROMPT).toContain("switch to a cuisine/category filter");
    expect(GENIE_SYSTEM_PROMPT).toContain("Omit city from search_restaurants");
    expect(GENIE_SYSTEM_PROMPT).toContain("Never guess a city");
    expect(GENIE_SYSTEM_PROMPT).toContain("Do not claim a diet or allergen conflict unless");
  });
});
