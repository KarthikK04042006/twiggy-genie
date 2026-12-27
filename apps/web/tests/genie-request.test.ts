import { describe, expect, it } from "vitest";
import {
  CHAT_MAX_MESSAGES,
  GENIE_MAX_STEPS,
  GENERIC_CHAT_ERROR_MESSAGE,
  INVALID_TOOL_INPUT_USER_MESSAGE,
  normalizeOptionalRupeesInput,
  parseBearerToken,
  parseChatRequest,
  RATE_LIMIT_USER_MESSAGE,
  REQUIRED_GENIE_TOOLS,
  SERVICE_UNAVAILABLE_USER_MESSAGE,
  summarizeStreamError,
  TIMEOUT_USER_MESSAGE,
  toSafeChatErrorMessage,
  webAddToCartInputSchema,
  webPreviewOrderInputSchema,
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

describe("safe chat stream error mapping", () => {
  it("maps 429 and RetryError-wrapped rate limits without leaking details", () => {
    const wrapped = {
      name: "AI_RetryError",
      message: "Failed after 3 attempts. secret-key-must-not-leak",
      lastError: {
        name: "AI_APICallError",
        statusCode: 429,
        message: "Too Many Requests",
        responseBody: "internal-provider-payload",
      },
    };
    expect(toSafeChatErrorMessage(wrapped)).toBe(RATE_LIMIT_USER_MESSAGE);
    expect(toSafeChatErrorMessage(wrapped)).not.toContain("secret-key");
    expect(toSafeChatErrorMessage(wrapped)).not.toContain("internal-provider");
    expect(summarizeStreamError(wrapped)).toEqual({
      kind: "rate_limit",
      name: "AI_RetryError",
      statusCode: 429,
      code: null,
    });

    const textOnly = new Error("AI_APICallError: Too Many Requests");
    expect(toSafeChatErrorMessage(textOnly)).toBe(RATE_LIMIT_USER_MESSAGE);
  });

  it("maps 503 and timeout errors safely and hides unknown error details", () => {
    expect(
      toSafeChatErrorMessage({ name: "AI_APICallError", statusCode: 503 }),
    ).toBe(SERVICE_UNAVAILABLE_USER_MESSAGE);

    const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    expect(toSafeChatErrorMessage(timeout)).toBe(TIMEOUT_USER_MESSAGE);

    const unknown = new Error("boom: sensitive-token-value");
    expect(toSafeChatErrorMessage(unknown)).toBe(GENERIC_CHAT_ERROR_MESSAGE);
    expect(toSafeChatErrorMessage(unknown)).not.toContain("sensitive-token-value");
    expect(summarizeStreamError(unknown)).toEqual({
      kind: "unknown",
      name: "Error",
      statusCode: null,
      code: null,
    });
  });

  it("maps invalid tool input and safe rule errors without leaking raw details", () => {
    expect(
      toSafeChatErrorMessage({
        name: "AI_InvalidToolInputError",
        message: "Invalid input for tool preview_order: internal stack",
      }),
    ).toBe(INVALID_TOOL_INPUT_USER_MESSAGE);

    expect(
      toSafeChatErrorMessage({
        code: "MAX_TOTAL_EXCEEDED",
        message: "raw details secret",
      }),
    ).toBe("The order total exceeds your spoken maximum limit.");

    expect(
      toSafeChatErrorMessage({
        error: { code: "CROSS_CITY_NOT_ALLOWED", message: "raw details" },
      }),
    ).toBe("You can only order from restaurants in your saved delivery city.");
  });

  it("normalizes exact numeric string and empty string max_total_rupees without weakening validation", () => {
    expect(normalizeOptionalRupeesInput("300")).toBe(300);
    expect(normalizeOptionalRupeesInput("300.50")).toBe(300.5);
    expect(normalizeOptionalRupeesInput("null")).toBeUndefined();
    expect(normalizeOptionalRupeesInput("")).toBeUndefined();
    expect(normalizeOptionalRupeesInput(null)).toBeNull();

    expect(
      webPreviewOrderInputSchema.parse({ max_total_rupees: "300" }),
    ).toEqual({ max_total_rupees: 300 });
    expect(
      webPreviewOrderInputSchema.parse({ max_total_rupees: "null" }),
    ).toEqual({ max_total_rupees: undefined });
    expect(
      webPreviewOrderInputSchema.parse({ max_total_rupees: null }),
    ).toEqual({ max_total_rupees: null });
    expect(
      webAddToCartInputSchema.parse({
        dish_id: "D0001",
        quantity: 1,
        max_total_rupees: "300",
      }),
    ).toMatchObject({ dish_id: "D0001", quantity: 1, max_total_rupees: 300 });

    expect(
      webPreviewOrderInputSchema.safeParse({ max_total_rupees: "abc" }).success,
    ).toBe(false);
    expect(
      webPreviewOrderInputSchema.safeParse({ max_total_rupees: "-10" }).success,
    ).toBe(false);
    expect(
      webPreviewOrderInputSchema.safeParse({ max_total_rupees: "300.123" })
        .success,
    ).toBe(false);
    expect(
      webAddToCartInputSchema.safeParse({ dish_id: "D0001", quantity: "2" })
        .success,
    ).toBe(false);
    expect(
      webAddToCartInputSchema.safeParse({ dish_id: "bad-id", quantity: 1 })
        .success,
    ).toBe(false);
  });
});
