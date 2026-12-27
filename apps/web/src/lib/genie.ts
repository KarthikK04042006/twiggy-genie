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
    inputSchema: mcpAddToCartInputSchema,
    outputSchema: mcpAddToCartOutputSchema,
  },
  view_cart: {
    inputSchema: mcpViewCartInputSchema,
    outputSchema: mcpViewCartOutputSchema,
  },
  preview_order: {
    inputSchema: mcpPreviewOrderInputSchema,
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
export const GENERIC_CHAT_ERROR_MESSAGE =
  "The assistant could not complete this request.";

export type StreamErrorKind =
  | "rate_limit"
  | "unavailable"
  | "timeout"
  | "unknown";

export interface StreamErrorSummary {
  kind: StreamErrorKind;
  name: string;
  statusCode: number | null;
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
  let kind: StreamErrorKind = "unknown";

  for (const item of chain) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.name === "string" && record.name.length > 0 && name === "Error") {
      name = record.name;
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
    }
  }

  return { kind, name, statusCode };
}

export function toSafeChatErrorMessage(error: unknown): string {
  const { kind } = summarizeStreamError(error);
  if (kind === "rate_limit") {
    return RATE_LIMIT_USER_MESSAGE;
  }
  if (kind === "unavailable") {
    return SERVICE_UNAVAILABLE_USER_MESSAGE;
  }
  if (kind === "timeout") {
    return TIMEOUT_USER_MESSAGE;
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
