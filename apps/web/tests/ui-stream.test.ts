import { describe, expect, it } from "vitest";
import {
  consumeUiSseResponse,
  extractSseDataEvents,
  normalizeToolResult,
  parseSseChunksFromText,
  UIMessageTurnAccumulator,
} from "../src/lib/ui-stream";

function sse(chunks: unknown[]): string {
  return chunks
    .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
    .join("");
}

describe("SSE parsing", () => {
  it("extracts complete events and keeps the remainder", () => {
    const result = extractSseDataEvents(
      'data: {"a":1}\n\ndata: {"b":',
      false,
    );
    expect(result.events).toEqual(['{"a":1}']);
    expect(result.rest).toBe('data: {"b":');
  });

  it("parses events and reports malformed json", () => {
    const parsed = parseSseChunksFromText(
      'data: {"type":"text-delta","delta":"hi"}\n\ndata: not-json\n\ndata: [DONE]\n\n',
    );
    expect(parsed.chunks).toHaveLength(1);
    expect(parsed.errors).toHaveLength(1);
  });
});

describe("normalizeToolResult", () => {
  it("unwraps MCP structured content", () => {
    const result = normalizeToolResult({
      content: [{ type: "text", text: '{"ok":true}' }],
      structuredContent: { ok: true, cart: { empty: false } },
    });
    expect(result.isError).toBe(false);
    expect(result.data).toEqual({ ok: true, cart: { empty: false } });
  });

  it("extracts structured tool errors", () => {
    const result = normalizeToolResult({
      isError: true,
      structuredContent: {
        ok: false,
        error: {
          code: "EXTRA_CONFIRMATION_REQUIRED",
          message: "Confirm again",
          missing_acknowledgements: ["extra_confirmation"],
        },
      },
    });
    expect(result.isError).toBe(true);
    expect(result.error?.code).toBe("EXTRA_CONFIRMATION_REQUIRED");
    expect(result.error?.missing_acknowledgements).toEqual([
      "extra_confirmation",
    ]);
  });

  it("treats ok false payloads as errors", () => {
    const result = normalizeToolResult({
      ok: false,
      error: { code: "NOT_FOUND", message: "Missing" },
    });
    expect(result.isError).toBe(true);
    expect(result.error?.code).toBe("NOT_FOUND");
  });
});

describe("UI message accumulator", () => {
  it("builds text, tool calls, errors, and usage from stream chunks", () => {
    const accumulator = new UIMessageTurnAccumulator();
    const chunks = [
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Hello " },
      { type: "text-delta", id: "t1", delta: "there" },
      { type: "text-end", id: "t1" },
      {
        type: "tool-input-available",
        toolCallId: "call1",
        toolName: "view_cart",
        input: {},
      },
      {
        type: "tool-output-available",
        toolCallId: "call1",
        output: {
          structuredContent: { empty: true },
          content: [{ type: "text", text: '{"empty":true}' }],
        },
      },
      {
        type: "finish",
        finishReason: "stop",
        messageMetadata: {
          totalUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        },
      },
    ];
    for (const chunk of chunks) {
      accumulator.push(chunk);
    }
    const turn = accumulator.getResult();
    expect(turn.text).toBe("Hello there");
    expect(turn.toolCalls).toHaveLength(1);
    expect(turn.toolCalls[0]?.toolName).toBe("view_cart");
    expect(turn.toolCalls[0]?.state).toBe("output-available");
    expect(turn.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      hasUsage: true,
    });
    expect(turn.errors).toEqual([]);
  });

  it("records tool output errors", () => {
    const accumulator = new UIMessageTurnAccumulator();
    accumulator.push({
      type: "tool-input-available",
      toolCallId: "call2",
      toolName: "place_order",
      input: { confirmation_id: "x" },
    });
    accumulator.push({
      type: "tool-output-error",
      toolCallId: "call2",
      errorText: JSON.stringify({
        ok: false,
        error: { code: "CONFIRMATION_USED", message: "Already used" },
      }),
    });
    const turn = accumulator.getResult();
    expect(turn.toolCalls[0]?.state).toBe("output-error");
    expect(turn.toolCalls[0]?.result?.error?.code).toBe("CONFIRMATION_USED");
  });

  it("consumes an SSE response body", async () => {
    const body = sse([
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Hi" },
      { type: "text-end", id: "t1" },
    ]);
    const response = new Response(body);
    const turn = await consumeUiSseResponse(response);
    expect(turn.text).toBe("Hi");
  });
});
