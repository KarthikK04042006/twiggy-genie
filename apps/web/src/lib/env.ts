import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

export type LlmProviderName =
  | "openai"
  | "anthropic"
  | "openrouter"
  | "gemini"
  | "sarvam";

export interface LlmConfig {
  provider: LlmProviderName;
  model: string;
  apiKey: string;
  baseUrl: string | null;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function getServerUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.TWIGGY_SERVER_URL?.trim() || "http://localhost:3001";
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigError("TWIGGY_SERVER_URL must be a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigError("TWIGGY_SERVER_URL must use http or https");
  }
  return parsed.toString().replace(/\/$/, "");
}

export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const providerRaw = env.LLM_PROVIDER?.trim().toLowerCase();
  if (
    providerRaw !== "openai" &&
    providerRaw !== "anthropic" &&
    providerRaw !== "openrouter" &&
    providerRaw !== "gemini" &&
    providerRaw !== "sarvam"
  ) {
    throw new ConfigError(
      "LLM_PROVIDER must be one of: openai, anthropic, openrouter, gemini, sarvam",
    );
  }

  const model = env.LLM_MODEL?.trim();
  if (!model) {
    throw new ConfigError("LLM_MODEL is required");
  }

  const providerKey =
    providerRaw === "openai"
      ? env.OPENAI_API_KEY?.trim()
      : providerRaw === "anthropic"
        ? env.ANTHROPIC_API_KEY?.trim()
        : providerRaw === "openrouter"
          ? env.OPENROUTER_API_KEY?.trim()
          : providerRaw === "gemini"
            ? env.GEMINI_API_KEY?.trim()
            : env.SARVAM_API_KEY?.trim();
  const apiKey = env.LLM_API_KEY?.trim() || providerKey;
  if (!apiKey) {
    throw new ConfigError(
      "LLM_API_KEY or the provider-specific API key is required",
    );
  }

  const baseUrl =
    env.LLM_BASE_URL?.trim() ||
    (providerRaw === "openrouter"
      ? "https://openrouter.ai/api/v1"
      : providerRaw === "gemini"
        ? "https://generativelanguage.googleapis.com/v1beta/openai/"
        : providerRaw === "sarvam"
          ? "https://api.sarvam.ai/v2"
          : null);

  return {
    provider: providerRaw,
    model,
    apiKey,
    baseUrl,
  };
}

export function createLlmModel(config: LlmConfig): LanguageModel {
  if (config.provider === "openai") {
    const provider = createOpenAI({
      apiKey: config.apiKey,
      ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
    });
    return provider(config.model);
  }
  if (config.provider === "anthropic") {
    const provider = createAnthropic({
      apiKey: config.apiKey,
      ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
    });
    return provider(config.model);
  }
  const provider = createOpenAICompatible({
    name: config.provider,
    apiKey: config.apiKey,
    baseURL:
      config.baseUrl ??
      (config.provider === "gemini"
        ? "https://generativelanguage.googleapis.com/v1beta/openai/"
        : config.provider === "sarvam"
          ? "https://api.sarvam.ai/v2"
          : "https://openrouter.ai/api/v1"),
    includeUsage: true,
  });
  return provider(config.model);
}
