export interface TokenUsageTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  hasUsage: boolean;
}

export interface ToolErrorShape {
  code?: string;
  message: string;
  details?: unknown;
  next_step?: string;
  missing_acknowledgements?: string[];
  raw?: unknown;
}

export interface NormalizedToolResult {
  isError: boolean;
  data: unknown;
  error: ToolErrorShape | null;
  raw: unknown;
}

export type ToolCallState =
  | "input-available"
  | "output-available"
  | "output-error";

export interface ParsedToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
  output?: unknown;
  errorText?: string;
  state: ToolCallState;
  dynamic: boolean;
  result: NormalizedToolResult | null;
}

export type LooseTextPart = { type: "text"; text: string };

export type LooseToolPart =
  | {
      type: `tool-${string}`;
      toolCallId: string;
      state: ToolCallState;
      input: unknown;
      output?: unknown;
      errorText?: string;
    }
  | {
      type: "dynamic-tool";
      toolName: string;
      toolCallId: string;
      state: ToolCallState;
      input: unknown;
      output?: unknown;
      errorText?: string;
    };

export type LooseMessagePart = LooseTextPart | LooseToolPart;

export interface ParsedTurn {
  text: string;
  parts: LooseMessagePart[];
  toolCalls: ParsedToolCall[];
  errors: string[];
  usage: TokenUsageTotals;
  finishReason: string | null;
}

export interface SseExtraction {
  events: string[];
  rest: string;
}

interface RawChunk {
  type?: unknown;
  [key: string]: unknown;
}

interface ToolRecord {
  call: ParsedToolCall;
  part: LooseToolPart;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractError(value: unknown): ToolErrorShape | null {
  if (!isRecord(value)) {
    return null;
  }
  const errorValue = value.error;
  if (isRecord(errorValue)) {
    const code =
      typeof errorValue.code === "string" ? errorValue.code : undefined;
    const message =
      typeof errorValue.message === "string"
        ? errorValue.message
        : "Tool request failed";
    const nextStep =
      typeof errorValue.next_step === "string"
        ? errorValue.next_step
        : undefined;
    const missing = Array.isArray(errorValue.missing_acknowledgements)
      ? errorValue.missing_acknowledgements.filter(
          (item): item is string => typeof item === "string",
        )
      : undefined;
    return {
      ...(code !== undefined ? { code } : {}),
      message,
      details: errorValue.details,
      ...(nextStep !== undefined ? { next_step: nextStep } : {}),
      ...(missing !== undefined
        ? { missing_acknowledgements: missing }
        : {}),
      raw: value,
    };
  }
  if (typeof errorValue === "string") {
    return { message: errorValue, raw: value };
  }
  if (typeof value.code === "string" || typeof value.message === "string") {
    return {
      ...(typeof value.code === "string" ? { code: value.code } : {}),
      message:
        typeof value.message === "string"
          ? value.message
          : "Tool request failed",
      details: value.details,
      raw: value,
    };
  }
  return null;
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function envelopeText(record: Record<string, unknown>): string | null {
  const content = record.content;
  if (!Array.isArray(content)) {
    return null;
  }
  const texts: string[] = [];
  for (const part of content) {
    if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
      texts.push(part.text);
    }
  }
  return texts.length > 0 ? texts.join("\n") : null;
}

export function normalizeToolResult(
  output: unknown,
  errorText?: string,
): NormalizedToolResult {
  if (errorText !== undefined) {
    const parsed = parseJsonText(errorText);
    const structured = isRecord(parsed) ? extractError(parsed) : null;
    return {
      isError: true,
      data: null,
      error: structured ?? { message: errorText, raw: errorText },
      raw: parsed ?? errorText,
    };
  }

  if (!isRecord(output)) {
    return { isError: false, data: output, error: null, raw: output };
  }

  if (output.isError === true) {
    const structuredError = extractError(output.structuredContent);
    if (structuredError !== null) {
      return {
        isError: true,
        data: null,
        error: structuredError,
        raw: output,
      };
    }
    const text = envelopeText(output);
    if (text !== null) {
      const parsedText = parseJsonText(text);
      const parsedError = extractError(parsedText);
      return {
        isError: true,
        data: null,
        error: parsedError ?? { message: text, raw: output },
        raw: output,
      };
    }
    return {
      isError: true,
      data: null,
      error: { message: "Tool request failed", raw: output },
      raw: output,
    };
  }

  if (
    ("structuredContent" in output && "content" in output) ||
    ("content" in output && Array.isArray(output.content))
  ) {
    if (output.structuredContent !== undefined) {
      return normalizeToolResult(output.structuredContent);
    }
    const text = envelopeText(output);
    if (text !== null) {
      const parsed = parseJsonText(text);
      if (parsed !== null) {
        return normalizeToolResult(parsed);
      }
      return { isError: false, data: text, error: null, raw: output };
    }
  }

  const directError = extractError(output);
  if (output.ok === false && directError !== null) {
    return { isError: true, data: null, error: directError, raw: output };
  }

  return { isError: false, data: output, error: null, raw: output };
}

export function emptyUsage(): TokenUsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    hasUsage: false,
  };
}

export function addUsage(
  target: TokenUsageTotals,
  usage: TokenUsageTotals,
): TokenUsageTotals {
  return {
    inputTokens: target.inputTokens + usage.inputTokens,
    outputTokens: target.outputTokens + usage.outputTokens,
    totalTokens: target.totalTokens + usage.totalTokens,
    hasUsage: target.hasUsage || usage.hasUsage,
  };
}

function usageFromMetadata(value: unknown): TokenUsageTotals | null {
  if (!isRecord(value)) {
    return null;
  }
  const totalUsage = value.totalUsage;
  if (!isRecord(totalUsage)) {
    return null;
  }
  const inputTokens =
    typeof totalUsage.inputTokens === "number" ? totalUsage.inputTokens : 0;
  const outputTokens =
    typeof totalUsage.outputTokens === "number" ? totalUsage.outputTokens : 0;
  const totalTokens =
    typeof totalUsage.totalTokens === "number"
      ? totalUsage.totalTokens
      : inputTokens + outputTokens;
  const hasUsage =
    typeof totalUsage.inputTokens === "number" ||
    typeof totalUsage.outputTokens === "number" ||
    typeof totalUsage.totalTokens === "number";
  if (!hasUsage) {
    return null;
  }
  return { inputTokens, outputTokens, totalTokens, hasUsage: true };
}

export function extractSseDataEvents(
  buffer: string,
  flush = false,
): SseExtraction {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  let rest = "";
  if (!flush) {
    rest = blocks.pop() ?? "";
  } else if (blocks.length > 0 && blocks[blocks.length - 1] === "") {
    blocks.pop();
  }
  const events: string[] = [];
  for (const block of blocks) {
    if (block.trim().length === 0) {
      continue;
    }
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (dataLines.length > 0) {
      events.push(dataLines.join("\n"));
    }
  }
  return { events, rest };
}

export function parseSseChunksFromText(text: string): {
  chunks: unknown[];
  errors: string[];
} {
  const { events } = extractSseDataEvents(text, true);
  const chunks: unknown[] = [];
  const errors: string[] = [];
  for (const data of events) {
    if (data.trim() === "[DONE]") {
      continue;
    }
    try {
      chunks.push(JSON.parse(data) as unknown);
    } catch {
      errors.push("Could not parse UI stream event JSON");
    }
  }
  return { chunks, errors };
}

export class UIMessageTurnAccumulator {
  private readonly parts: LooseMessagePart[] = [];
  private readonly toolOrder: string[] = [];
  private readonly toolRecords = new Map<string, ToolRecord>();
  private readonly errors: string[] = [];
  private currentTextPart: { type: "text"; text: string } | null = null;
  private usage: TokenUsageTotals = emptyUsage();
  private finishReason: string | null = null;

  push(chunk: unknown): void {
    if (!isRecord(chunk)) {
      return;
    }
    const raw = chunk as RawChunk;
    const chunkType = typeof raw.type === "string" ? raw.type : "";
    switch (chunkType) {
      case "text-start": {
        const part: { type: "text"; text: string } = { type: "text", text: "" };
        this.parts.push(part);
        this.currentTextPart = part;
        break;
      }
      case "text-delta": {
        const delta = typeof raw.delta === "string" ? raw.delta : "";
        if (this.currentTextPart === null) {
          const part: { type: "text"; text: string } = {
            type: "text",
            text: "",
          };
          this.parts.push(part);
          this.currentTextPart = part;
        }
        this.currentTextPart.text += delta;
        break;
      }
      case "text-end": {
        this.currentTextPart = null;
        break;
      }
      case "tool-input-start": {
        break;
      }
      case "tool-input-available":
      case "tool-input-error": {
        this.upsertToolInput(raw, chunkType === "tool-input-error");
        break;
      }
      case "tool-output-available": {
        this.applyToolOutput(raw, false);
        break;
      }
      case "tool-output-error":
      case "tool-output-denied": {
        this.applyToolOutput(raw, true);
        break;
      }
      case "error": {
        const message =
          typeof raw.errorText === "string"
            ? raw.errorText
            : "Stream reported an error";
        this.errors.push(message);
        break;
      }
      case "abort": {
        this.errors.push("Stream was aborted");
        break;
      }
      case "finish": {
        if (typeof raw.finishReason === "string") {
          this.finishReason = raw.finishReason;
        }
        const rawMetadata = isRecord(raw.messageMetadata)
          ? raw.messageMetadata
          : null;
        const turnUsage =
          rawMetadata !== null ? usageFromMetadata(rawMetadata) : null;
        if (turnUsage !== null) {
          this.usage = turnUsage;
        }
        break;
      }
      default:
        break;
    }
  }

  private upsertToolInput(raw: RawChunk, isInputError: boolean): void {
    const toolCallId =
      typeof raw.toolCallId === "string" ? raw.toolCallId : "";
    const toolName = typeof raw.toolName === "string" ? raw.toolName : "unknown";
    if (toolCallId.length === 0) {
      return;
    }
    const dynamic = raw.dynamic === true;
    const input = raw.input;
    const existing = this.toolRecords.get(toolCallId);
    if (existing !== undefined) {
      existing.call.toolName = toolName;
      existing.call.input = input;
      existing.call.dynamic = dynamic;
      if (isInputError) {
        const errorText =
          typeof raw.errorText === "string"
            ? raw.errorText
            : "Invalid tool input";
        existing.call.state = "output-error";
        existing.call.errorText = errorText;
        existing.call.result = normalizeToolResult(undefined, errorText);
      }
      const part = existing.part;
      part.input = input;
      if (isInputError && typeof raw.errorText === "string") {
        part.errorText = raw.errorText;
      }
      return;
    }

    const call: ParsedToolCall = {
      toolCallId,
      toolName,
      input,
      state: "input-available",
      dynamic,
      result: null,
    };
    let part: LooseToolPart = dynamic
      ? {
          type: "dynamic-tool",
          toolName,
          toolCallId,
          state: "input-available",
          input,
        }
      : {
          type: `tool-${toolName}`,
          toolCallId,
          state: "input-available",
          input,
        };
    if (isInputError) {
      const errorText =
        typeof raw.errorText === "string"
          ? raw.errorText
          : "Invalid tool input";
      call.state = "output-error";
      call.errorText = errorText;
      call.result = normalizeToolResult(undefined, errorText);
      part = dynamic
        ? {
            type: "dynamic-tool",
            toolName,
            toolCallId,
            state: "output-error",
            input,
            errorText,
          }
        : {
            type: `tool-${toolName}`,
            toolCallId,
            state: "output-error",
            input,
            errorText,
          };
    }
    const record: ToolRecord = { call, part };
    this.toolRecords.set(toolCallId, record);
    this.toolOrder.push(toolCallId);
    this.parts.push(part);
  }

  private applyToolOutput(raw: RawChunk, isErrorChunk: boolean): void {
    const toolCallId =
      typeof raw.toolCallId === "string" ? raw.toolCallId : "";
    if (toolCallId.length === 0) {
      return;
    }
    let record = this.toolRecords.get(toolCallId);
    if (record === undefined) {
      const toolName =
        typeof raw.toolName === "string" ? raw.toolName : "unknown";
      const dynamic = raw.dynamic === true;
      const input = undefined;
      const call: ParsedToolCall = {
        toolCallId,
        toolName,
        input,
        state: "input-available",
        dynamic,
        result: null,
      };
      const part: LooseToolPart = dynamic
        ? {
            type: "dynamic-tool",
            toolName,
            toolCallId,
            state: "input-available",
            input,
          }
        : {
            type: `tool-${toolName}`,
            toolCallId,
            state: "input-available",
            input,
          };
      record = { call, part };
      this.toolRecords.set(toolCallId, record);
      this.toolOrder.push(toolCallId);
      this.parts.push(part);
    }

    if (!isErrorChunk) {
      if (raw.state === "input-streaming") {
        return;
      }
      const output = raw.output;
      const result = normalizeToolResult(output);
      record.call.state = "output-available";
      record.call.output = output;
      record.call.result = result;
      record.part.state = "output-available";
      record.part.output = output;
      return;
    }

    const errorText =
      typeof raw.errorText === "string"
        ? raw.errorText
        : raw.type === "tool-output-denied"
          ? "Tool output denied"
          : "Tool request failed";
    record.call.state = "output-error";
    record.call.errorText = errorText;
    record.call.result = normalizeToolResult(undefined, errorText);
    record.part.state = "output-error";
    record.part.errorText = errorText;
  }

  getResult(): ParsedTurn {
    const parts = this.parts.filter(
      (part) => part.type !== "text" || part.text.length > 0,
    );
    const textParts = parts.filter(
      (part): part is LooseTextPart => part.type === "text",
    );
    const text = textParts.map((part) => part.text).join("\n").trim();
    const toolCalls = this.toolOrder
      .map((toolCallId) => this.toolRecords.get(toolCallId)?.call)
      .filter((call): call is ParsedToolCall => call !== undefined);
    return {
      text,
      parts,
      toolCalls,
      errors: [...this.errors],
      usage: this.usage,
      finishReason: this.finishReason,
    };
  }
}

function feedText(accumulator: UIMessageTurnAccumulator, text: string): void {
  const { chunks, errors } = parseSseChunksFromText(text);
  for (const chunk of chunks) {
    accumulator.push(chunk);
  }
  for (const error of errors) {
    accumulator.push({ type: "error", errorText: error });
  }
}

export async function consumeUiSseResponse(
  response: Response,
): Promise<ParsedTurn> {
  const accumulator = new UIMessageTurnAccumulator();
  if (response.body === null) {
    feedText(accumulator, await response.text());
    return accumulator.getResult();
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = extractSseDataEvents(buffer, false);
      buffer = rest;
      for (const data of events) {
        if (data.trim() === "[DONE]") {
          continue;
        }
        try {
          accumulator.push(JSON.parse(data) as unknown);
        } catch {
          accumulator.push({
            type: "error",
            errorText: "Could not parse UI stream event JSON",
          });
        }
      }
    }
    buffer += decoder.decode();
    const { events } = extractSseDataEvents(buffer, true);
    for (const data of events) {
      if (data.trim() === "[DONE]") {
        continue;
      }
      try {
        accumulator.push(JSON.parse(data) as unknown);
      } catch {
        accumulator.push({
          type: "error",
          errorText: "Could not parse UI stream event JSON",
        });
      }
    }
  } finally {
    reader.releaseLock();
  }
  return accumulator.getResult();
}
