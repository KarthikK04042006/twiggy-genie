import { createMCPClient } from "@ai-sdk/mcp";
import {
  mcpAddToCartInputSchema,
  mcpAddToCartOutputSchema,
  mcpCancelOrderInputSchema,
  mcpCancelOrderOutputSchema,
  mcpGetMenuInputSchema,
  mcpGetMenuOutputSchema,
  mcpPlaceOrderInputSchema,
  mcpPlaceOrderOutputSchema,
  mcpPreviewOrderInputSchema,
  mcpPreviewOrderOutputSchema,
  mcpSearchRestaurantsInputSchema,
  mcpSearchRestaurantsOutputSchema,
  mcpTrackOrderInputSchema,
  mcpTrackOrderOutputSchema,
  mcpViewCartInputSchema,
  mcpViewCartOutputSchema,
} from "@twiggy/shared";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  safeValidateUIMessages,
  stepCountIs,
  streamText,
  toUIMessageStream,
  type LanguageModel,
} from "ai";
import { z } from "zod";
import type { GenieUIMessage } from "./chat-types";
import { wrapToolsWithConfirmationGate } from "./confirmation-gate";
import { GENIE_SYSTEM_PROMPT } from "./prompt";

export const REQUIRED_GENIE_TOOLS = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
] as const;

export function normalizeOptionalRupeesInput(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "null") {
    return undefined;
  }
  if (/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return value;
}

const webMaxTotalRupeesSchema = z.preprocess(
  normalizeOptionalRupeesInput,
  mcpPreviewOrderInputSchema.shape.max_total_rupees,
);

export const webAddToCartInputSchema = z.strictObject({
  ...mcpAddToCartInputSchema.shape,
  max_total_rupees: webMaxTotalRupeesSchema,
});

export const webPreviewOrderInputSchema = z.strictObject({
  ...mcpPreviewOrderInputSchema.shape,
  max_total_rupees: webMaxTotalRupeesSchema,
});

export const GENIE_TOOL_SCHEMAS = {
  search_restaurants: {
    inputSchema: mcpSearchRestaurantsInputSchema,
    outputSchema: mcpSearchRestaurantsOutputSchema,
  },
  get_menu: {
    inputSchema: mcpGetMenuInputSchema,
    outputSchema: mcpGetMenuOutputSchema,
  },
  add_to_cart: {
    inputSchema: webAddToCartInputSchema,
    outputSchema: mcpAddToCartOutputSchema,
  },
  view_cart: {
    inputSchema: mcpViewCartInputSchema,
    outputSchema: mcpViewCartOutputSchema,
  },
  preview_order: {
    inputSchema: webPreviewOrderInputSchema,
    outputSchema: mcpPreviewOrderOutputSchema,
  },
  place_order: {
    inputSchema: mcpPlaceOrderInputSchema,
    outputSchema: mcpPlaceOrderOutputSchema,
  },
  track_order: {
    inputSchema: mcpTrackOrderInputSchema,
    outputSchema: mcpTrackOrderOutputSchema,
  },
  cancel_order: {
    inputSchema: mcpCancelOrderInputSchema,
    outputSchema: mcpCancelOrderOutputSchema,
  },
} as const;

export const CHAT_MAX_MESSAGES = 100;
export const CHAT_MAX_TOTAL_TEXT = 200_000;
export const GENIE_MAX_STEPS = 16;

export const RATE_LIMIT_USER_MESSAGE =
  "The AI service is busy right now. Please try again in a minute.";
export const SERVICE_UNAVAILABLE_USER_MESSAGE =
  "The AI service is temporarily unavailable. Please try again in a minute.";
export const TIMEOUT_USER_MESSAGE =
  "The request took too long. Please try again in a minute.";
export const INVALID_TOOL_INPUT_USER_MESSAGE =
  "The assistant sent invalid parameters for that action. Please try again.";
export const GENERIC_CHAT_ERROR_MESSAGE =
  "The assistant could not complete this request.";

const SAFE_RULE_ERROR_MESSAGES: Record<string, string> = {
  RESTAURANT_CLOSED: "This restaurant is currently closed.",
  GUARDRAIL_VIOLATION:
    "That dish is blocked by your diet or allergen profile.",
  CROSS_CITY_NOT_ALLOWED:
    "You can only order from restaurants in your saved delivery city.",
  CART_RESTAURANT_MISMATCH:
    "Your cart already has items from another restaurant.",
  CART_EMPTY: "Your cart is empty.",
  MAX_TOTAL_EXCEEDED: "The order total exceeds your spoken maximum limit.",
  CONFIRMATION_REQUIRED:
    "Please review the order preview and explicitly confirm before placing the order.",
  CONFIRMATION_INVALID:
    "The order confirmation is invalid. Please preview the order again.",
  CONFIRMATION_EXPIRED:
    "The order confirmation expired. Please preview the order again.",
  CONFIRMATION_USED: "That order confirmation was already used.",
  CONFIRMATION_STALE:
    "Your cart changed since the preview. Please preview the order again.",
  EXTRA_CONFIRMATION_REQUIRED:
    "Orders above Rs 2,000 require a separate explicit confirmation.",
  OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED:
    "Please explicitly confirm going over your default budget.",
  QUANTITY_LIMIT_EXCEEDED: "Quantity must be between 1 and 20.",
  CANNOT_CANCEL: "This order can no longer be cancelled.",
  NOT_FOUND: "The requested item could not be found.",
};

export type StreamErrorKind =
  | "rate_limit"
  | "unavailable"
  | "timeout"
  | "invalid_tool_input"
  | "rule_error"
  | "unknown";

export interface StreamErrorSummary {
  kind: StreamErrorKind;
  name: string;
  statusCode: number | null;
  code: string | null;
}

function collectErrorChain(error: unknown, maxDepth = 5): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < maxDepth && current !== undefined && current !== null; depth += 1) {
    chain.push(current);
    if (typeof current !== "object") {
      break;
    }
    const record = current as Record<string, unknown>;
    if ("lastError" in record && record.lastError !== undefined && record.lastError !== current) {
      current = record.lastError;
    } else if ("cause" in record && record.cause !== undefined && record.cause !== current) {
      current = record.cause;
    } else if (Array.isArray(record.errors) && record.errors.length > 0) {
      current = record.errors[record.errors.length - 1];
    } else {
      break;
    }
  }
  return chain;
}

export function summarizeStreamError(error: unknown): StreamErrorSummary {
  const chain = collectErrorChain(error);
  let name = "Error";
  let statusCode: number | null = null;
  let code: string | null = null;
  let kind: StreamErrorKind = "unknown";

  for (const item of chain) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.name === "string" && record.name.length > 0 && name === "Error") {
      name = record.name;
    }
    if (
      code === null &&
      typeof record.code === "string" &&
      record.code in SAFE_RULE_ERROR_MESSAGES
    ) {
      code = record.code;
      if (kind === "unknown") {
        kind = "rule_error";
      }
    }
    if (
      code === null &&
      typeof record.error === "object" &&
      record.error !== null &&
      typeof (record.error as Record<string, unknown>).code === "string" &&
      (record.error as Record<string, unknown>).code as string in SAFE_RULE_ERROR_MESSAGES
    ) {
      code = (record.error as Record<string, unknown>).code as string;
      if (kind === "unknown") {
        kind = "rule_error";
      }
    }
    if (typeof record.statusCode === "number" && Number.isInteger(record.statusCode)) {
      statusCode = record.statusCode;
      if (record.statusCode === 429) {
        kind = "rate_limit";
      } else if (record.statusCode === 503 && kind === "unknown") {
        kind = "unavailable";
      }
    }
    const message = typeof record.message === "string" ? record.message : "";
    if (
      kind === "unknown" &&
      /\b(?:429|too many requests|rate[- ]?limit|resource_exhausted|quota)\b/i.test(message)
    ) {
      kind = "rate_limit";
    } else if (
      kind === "unknown" &&
      /\b(?:503|service unavailable|overloaded)\b/i.test(message)
    ) {
      kind = "unavailable";
    } else if (
      kind === "unknown" &&
      (record.name === "TimeoutError" || /\btimed?\s*out\b/i.test(message))
    ) {
      kind = "timeout";
    } else if (
      kind === "unknown" &&
      (record.name === "AI_InvalidToolInputError" ||
        record.name === "InvalidToolInputError" ||
        /\bInvalid input for tool\b/i.test(message))
    ) {
      kind = "invalid_tool_input";
    }
  }

  return { kind, name, statusCode, code };
}

export function toSafeChatErrorMessage(error: unknown): string {
  const { kind, code } = summarizeStreamError(error);
  if (kind === "rate_limit") {
    return RATE_LIMIT_USER_MESSAGE;
  }
  if (kind === "unavailable") {
    return SERVICE_UNAVAILABLE_USER_MESSAGE;
  }
  if (kind === "timeout") {
    return TIMEOUT_USER_MESSAGE;
  }
  if (kind === "rule_error" && code !== null) {
    return SAFE_RULE_ERROR_MESSAGES[code] ?? GENERIC_CHAT_ERROR_MESSAGE;
  }
  if (kind === "invalid_tool_input") {
    return INVALID_TOOL_INPUT_USER_MESSAGE;
  }
  return GENERIC_CHAT_ERROR_MESSAGE;
}

export class UpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpstreamError";
  }
}

export interface ChatRequestParseResult {
  ok: boolean;
  messages: GenieUIMessage[];
  error?: string;
}

export function parseBearerToken(header: string | null): string | null {
  if (header === null) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export async function parseChatRequest(
  body: unknown,
): Promise<ChatRequestParseResult> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, messages: [], error: "Request body must be an object" };
  }
  const messagesValue = (body as Record<string, unknown>).messages;
  if (!Array.isArray(messagesValue)) {
    return { ok: false, messages: [], error: "messages must be an array" };
  }
  if (messagesValue.length === 0) {
    return { ok: false, messages: [], error: "messages must not be empty" };
  }
  if (messagesValue.length > CHAT_MAX_MESSAGES) {
    return {
      ok: false,
      messages: [],
      error: `messages must contain at most ${CHAT_MAX_MESSAGES} entries`,
    };
  }
  const validated = await safeValidateUIMessages<GenieUIMessage>({
    messages: messagesValue,
  });
  if (!validated.success) {
    return { ok: false, messages: [], error: "messages are invalid" };
  }
  let totalText = 0;
  for (const message of validated.data) {
    if (message.role !== "user" && message.role !== "assistant") {
      return {
        ok: false,
        messages: [],
        error: "Only user and assistant messages are allowed",
      };
    }
    for (const part of message.parts) {
      if (part.type === "text") {
        totalText += part.text.length;
      }
    }
  }
  if (totalText > CHAT_MAX_TOTAL_TEXT) {
    return { ok: false, messages: [], error: "Conversation is too large" };
  }
  return { ok: true, messages: validated.data };
}

export async function verifyUserToken(
  serverUrl: string,
  token: string,
): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch(`${serverUrl}/api/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new UpstreamError("Could not reach the commerce server");
  }
  if (response.status === 401 || response.status === 403) {
    return false;
  }
  if (!response.ok) {
    throw new UpstreamError("Commerce server rejected the session check");
  }
  return true;
}

export async function connectGenieMcp(
  serverUrl: string,
  token: string,
) {
  let client: Awaited<ReturnType<typeof createMCPClient>>;
  try {
    client = await createMCPClient({
      transport: {
        type: "http",
        url: `${serverUrl}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
      },
      clientName: "twiggy-genie-web",
      version: "1.0.0",
    });
  } catch {
    throw new UpstreamError("Could not connect to the MCP server");
  }
  try {
    const tools = await client.tools({ schemas: GENIE_TOOL_SCHEMAS });
    const missing = REQUIRED_GENIE_TOOLS.filter((name) => !(name in tools));
    if (missing.length > 0) {
      throw new UpstreamError(
        `MCP server is missing required tools: ${missing.join(", ")}`,
      );
    }
    return { client, tools };
  } catch (error) {
    try {
      await client.close();
    } catch {
      return Promise.reject(
        error instanceof Error
          ? error
          : new UpstreamError("MCP tool discovery failed"),
      );
    }
    throw error;
  }
}

export interface GenieChatOptions {
  serverUrl: string;
  token: string;
  model: LanguageModel;
  messages: GenieUIMessage[];
  abortSignal?: AbortSignal;
}

export async function runGenieChat(
  options: GenieChatOptions,
): Promise<Response> {
  const { client, tools } = await connectGenieMcp(options.serverUrl, options.token);
  let closed = false;
  const closeClient = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    try {
      await client.close();
    } catch {
      return;
    }
  };

  try {
    const gatedTools = wrapToolsWithConfirmationGate(tools, options.messages);
    const modelMessages = await convertToModelMessages(options.messages);
    const result = streamText({
      model: options.model,
      system: GENIE_SYSTEM_PROMPT,
      messages: modelMessages,
      tools: gatedTools,
      stopWhen: stepCountIs(GENIE_MAX_STEPS),
      maxRetries: 1,
      abortSignal: options.abortSignal,
      onError: ({ error }) => {
        console.error("Genie stream error", summarizeStreamError(error));
      },
      onAbort: async () => {
        await closeClient();
      },
      onEnd: async () => {
        await closeClient();
      },
    });

    const stream = toUIMessageStream({
      stream: result.stream,
      tools: gatedTools,
      originalMessages: options.messages,
      messageMetadata: ({ part }) => {
        if (part.type === "finish") {
          return { totalUsage: part.totalUsage };
        }
        return undefined;
      },
      onError: (error) => toSafeChatErrorMessage(error),
      onEnd: async () => {
        await closeClient();
      },
    });

    return createUIMessageStreamResponse({ stream });
  } catch (error) {
    await closeClient();
    if (error instanceof UpstreamError) {
      throw error;
    }
    throw new UpstreamError("Could not start the assistant stream");
  }
}
