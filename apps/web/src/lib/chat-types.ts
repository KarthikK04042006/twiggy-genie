import type { UIMessage } from "ai";

export interface GenieUsageMetadata {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface GenieMessageMetadata {
  totalUsage?: GenieUsageMetadata;
}

export type GenieUIMessage = UIMessage<GenieMessageMetadata>;
