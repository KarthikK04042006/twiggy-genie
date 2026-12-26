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
      abortSignal: options.abortSignal,
      onError: () => undefined,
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
      onError: () => "The assistant could not complete this request.",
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
