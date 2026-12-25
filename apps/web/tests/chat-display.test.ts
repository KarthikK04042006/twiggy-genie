import { describe, expect, it } from "vitest";
import { toToolPartView } from "../src/lib/chat-display";

describe("toToolPartView", () => {
  it("maps static and dynamic tool parts", () => {
    const staticView = toToolPartView({
      type: "tool-search_restaurants",
      toolCallId: "c1",
      state: "input-streaming",
      input: { city: "Delhi" },
    });
    expect(staticView).toMatchObject({
      toolCallId: "c1",
      toolName: "search_restaurants",
      state: "pending",
    });
    const dynamicView = toToolPartView({
      type: "dynamic-tool",
      toolName: "get_menu",
      toolCallId: "c2",
      state: "input-available",
      input: { restaurant_id: "R001" },
    });
    expect(dynamicView?.toolName).toBe("get_menu");
    expect(dynamicView?.state).toBe("pending");
  });

  it("marks normalized errors as output-error", () => {
    const view = toToolPartView({
      type: "tool-place_order",
      toolCallId: "c3",
      state: "output-available",
      input: {},
      output: {
        isError: true,
        structuredContent: {
          ok: false,
          error: { code: "CONFIRMATION_USED", message: "Already used" },
        },
      },
    });
    expect(view?.state).toBe("output-error");
    expect(view?.errorText).toBe("Already used");
  });

  it("ignores non-tool parts", () => {
    expect(toToolPartView({ type: "text", text: "hello" })).toBeNull();
    expect(toToolPartView(null)).toBeNull();
  });
});
