import { describe, expect, it } from "vitest";
import { ConfigError, getServerUrl, loadLlmConfig } from "../src/lib/env";

function env(values: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return { NODE_ENV: "test", ...values };
}

describe("web env config", () => {
  it("defaults server URL and strips trailing slash", () => {
    expect(getServerUrl(env({}))).toBe("http://localhost:3001");
    expect(
      getServerUrl(env({ TWIGGY_SERVER_URL: "https://api.twiggy.test/" })),
    ).toBe("https://api.twiggy.test");
  });

  it("rejects invalid server URLs", () => {
    expect(() => getServerUrl(env({ TWIGGY_SERVER_URL: "not a url" }))).toThrow(
      ConfigError,
    );
    expect(() => getServerUrl(env({ TWIGGY_SERVER_URL: "ftp://example.test" }))).toThrow(
      ConfigError,
    );
  });

  it("loads provider model and key from env", () => {
    expect(
      loadLlmConfig(env({
        LLM_PROVIDER: "openai",
        LLM_MODEL: "gpt-test",
        OPENAI_API_KEY: "key-123",
      })),
    ).toEqual({
      provider: "openai",
      model: "gpt-test",
      apiKey: "key-123",
      baseUrl: null,
    });
  });

  it("prefers LLM_API_KEY and defaults openrouter base URL", () => {
    expect(
      loadLlmConfig(env({
        LLM_PROVIDER: "OpenRouter",
        LLM_MODEL: "vendor/model",
        OPENROUTER_API_KEY: "provider-key",
        LLM_API_KEY: "shared-key",
      })),
    ).toEqual({
      provider: "openrouter",
      model: "vendor/model",
      apiKey: "shared-key",
      baseUrl: "https://openrouter.ai/api/v1",
    });
  });

  it("loads gemini with OpenAI-compatible base URL and GEMINI_API_KEY fallback", () => {
    expect(
      loadLlmConfig(env({
        LLM_PROVIDER: "gemini",
        LLM_MODEL: "gemini-3.8-flash",
        GEMINI_API_KEY: "gemini-key",
      })),
    ).toEqual({
      provider: "gemini",
      model: "gemini-3.8-flash",
      apiKey: "gemini-key",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    });
  });

  it("loads sarvam with v2 chat-completions base URL and SARVAM_API_KEY fallback", () => {
    expect(
      loadLlmConfig(
        env({
          LLM_PROVIDER: "sarvam",
          LLM_MODEL: "sarvam-105b",
          SARVAM_API_KEY: "sarvam-key",
        }),
      ),
    ).toEqual({
      provider: "sarvam",
      model: "sarvam-105b",
      apiKey: "sarvam-key",
      baseUrl: "https://api.sarvam.ai/v2",
    });
  });

  it("requires a supported provider, model, and key", () => {
    expect(() => loadLlmConfig(env({}))).toThrow(ConfigError);
    expect(() =>
      loadLlmConfig(env({ LLM_PROVIDER: "other", LLM_MODEL: "x", LLM_API_KEY: "k" })),
    ).toThrow(ConfigError);
    expect(() =>
      loadLlmConfig(env({ LLM_PROVIDER: "openai", LLM_API_KEY: "k" })),
    ).toThrow(ConfigError);
    expect(() =>
      loadLlmConfig(env({ LLM_PROVIDER: "anthropic", LLM_MODEL: "claude-test" })),
    ).toThrow(ConfigError);
  });
});

