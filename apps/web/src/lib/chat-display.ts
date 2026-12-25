import {
  normalizeToolResult,
  type NormalizedToolResult,
} from "./ui-stream";

export type ToolViewState =
  | "pending"
  | "output-available"
  | "output-error";

export interface ToolPartView {
  toolCallId: string;
  toolName: string;
  state: ToolViewState;
  input: unknown;
  result: NormalizedToolResult | null;
  errorText?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toToolPartView(part: unknown): ToolPartView | null {
  if (!isRecord(part)) {
    return null;
  }
  const partType = typeof part.type === "string" ? part.type : "";
  let toolName: string | null = null;
  if (partType === "dynamic-tool") {
    toolName = typeof part.toolName === "string" ? part.toolName : null;
  } else if (partType.startsWith("tool-") && partType.length > 5) {
    toolName = partType.slice(5);
  }
  if (toolName === null) {
    return null;
  }
  const toolCallId =
    typeof part.toolCallId === "string" ? part.toolCallId : "";
  const stateRaw = typeof part.state === "string" ? part.state : "input-streaming";
  const input = part.input;
  if (stateRaw === "output-available") {
    const result = normalizeToolResult(part.output);
    return {
      toolCallId,
      toolName,
      state: result.isError ? "output-error" : "output-available",
      input,
      result,
      ...(result.error !== null ? { errorText: result.error.message } : {}),
    };
  }
  if (stateRaw === "output-error" || stateRaw === "output-denied") {
    const fallback =
      stateRaw === "output-denied"
        ? "Tool output was denied"
        : "Tool request failed";
    const errorText =
      typeof part.errorText === "string" ? part.errorText : fallback;
    const result = normalizeToolResult(undefined, errorText);
    return {
      toolCallId,
      toolName,
      state: "output-error",
      input,
      result,
      errorText,
    };
  }
  return {
    toolCallId,
    toolName,
    state: "pending",
    input,
    result: null,
  };
}
