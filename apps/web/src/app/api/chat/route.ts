import type { LanguageModel } from "ai";
import {
  ConfigError,
  createLlmModel,
  getServerUrl,
  loadLlmConfig,
} from "../../../lib/env";
import {
  parseBearerToken,
  parseChatRequest,
  runGenieChat,
  UpstreamError,
  verifyUserToken,
} from "../../../lib/genie";
import { jsonError } from "../../../lib/http";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request): Promise<Response> {
  const token = parseBearerToken(request.headers.get("authorization"));
  if (token === null) {
    return jsonError(401, "UNAUTHORIZED", "Bearer token is required");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "INVALID_JSON", "Request body must be valid JSON");
  }

  const parsed = await parseChatRequest(body);
  if (!parsed.ok) {
    return jsonError(
      400,
      "VALIDATION_ERROR",
      parsed.error ?? "Invalid chat request",
    );
  }

  let serverUrl: string;
  try {
    serverUrl = getServerUrl();
  } catch (error) {
    return jsonError(
      500,
      "CONFIG_ERROR",
      error instanceof ConfigError
        ? error.message
        : "Server configuration is invalid",
    );
  }

  try {
    const tokenValid = await verifyUserToken(serverUrl, token);
    if (!tokenValid) {
      return jsonError(401, "UNAUTHORIZED", "Session token is not valid");
    }
  } catch (error) {
    return jsonError(
      502,
      "SERVER_UNAVAILABLE",
      error instanceof UpstreamError
        ? error.message
        : "Commerce server is unavailable",
    );
  }

  let model: LanguageModel;
  try {
    model = createLlmModel(loadLlmConfig());
  } catch (error) {
    return jsonError(
      500,
      "CONFIG_ERROR",
      error instanceof ConfigError
        ? error.message
        : "Assistant model configuration is invalid",
    );
  }

  try {
    return await runGenieChat({
      serverUrl,
      token,
      model,
      messages: parsed.messages,
      abortSignal: request.signal,
    });
  } catch (error) {
    if (error instanceof UpstreamError) {
      return jsonError(502, "MCP_UNAVAILABLE", error.message);
    }
    return jsonError(
      500,
      "INTERNAL_ERROR",
      "The assistant could not process the request",
    );
  }
}
