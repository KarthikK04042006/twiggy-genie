import type { GenieUIMessage } from "./chat-types";
import { normalizeToolResult } from "./ui-stream";

export interface ActivePreviewSnapshot {
  confirmationId: string;
  overBudget: boolean;
  requiresExtraConfirmation: boolean;
  totalRupees: number | null;
  previewTurnIndex: number;
  lastShownTurnIndex: number;
}

export interface ConfirmationGateFailure {
  code:
    | "CONFIRMATION_REQUIRED"
    | "CONFIRMATION_INVALID"
    | "CONFIRMATION_STALE"
    | "CONFIRMATION_USED"
    | "OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED"
    | "EXTRA_CONFIRMATION_REQUIRED";
  message: string;
  next_step: string;
  missing_acknowledgements?: string[];
}

export type ConfirmationGateDecision =
  | { allowed: true; preview: ActivePreviewSnapshot }
  | { allowed: false; error: ConfirmationGateFailure };

export interface TurnGateContext {
  previewCalledThisTurn: boolean;
  cartMutatedThisTurn: boolean;
  placeSucceededThisTurn: boolean;
}

interface ConversationTurn {
  userIndex: number;
  userText: string;
  assistantMessages: GenieUIMessage[];
}

const NON_CONFIRMATION_PATTERN =
  /\?|\b(?:no|nope|nah|not|never|don'?t|do not|didn'?t|did not|won'?t|will not|wouldn'?t|can'?t|cannot|couldn'?t|shouldn'?t|stop|wait|hold\s+on|cancel|abort|never\s*mind|maybe|perhaps|unsure|later|but|however|except|unless|although|instead|without|else|rather|prefer|change|swap|replace|remove|delete|drop|add|edit|modify|update|adjust|switch|different|another|make\s+it|actually|what|why|when|where|how|which|who)\b/i;

const AFFIRMATIVE_START_PATTERN =
  /^\s*(?:yes|yep|yeah|yup|sure|ok(?:ay)?|confirm(?:ed)?|go\s+ahead|please\s+(?:confirm|go\s+ahead|place\s+(?:it|the\s+order))|place\s+(?:it|the\s+order)|do\s+it|i\s+(?:confirm|acknowledge|agree|accept))\b/i;

const OVER_BUDGET_CONFIRMATION_PATTERN =
  /\b(?:over[- ]?budget|over\s+(?:my|the)\s+(?:default\s+)?budget|exceed(?:s|ing)?\s+(?:my|the)\s+(?:default\s+)?budget|above\s+(?:my|the)\s+(?:default\s+)?budget|beyond\s+(?:my|the)\s+(?:default\s+)?budget|more\s+than\s+(?:my|the)\s+(?:default\s+)?budget|higher\s+than\s+(?:my|the)\s+(?:default\s+)?budget)\b/i;

const EXTRA_CONFIRMATION_PATTERN =
  /(?:\b(?:above|over|exceed(?:s|ing)?|more\s+than|beyond|greater\s+than)\s+(?:rs\.?|inr|₹)?\s*2,?000\b|\b(?:rs\.?|inr|₹)?\s*2,?000\b|\bextra\s+confirmation\b|\bsecond\s+confirmation\b|\bdouble\s+confirmation\b|\bhigh[- ]value\s+order\b|\blarge\s+order\b)/i;

const CONFIRMATION_CLEARING_ERRORS = new Set([
  "CONFIRMATION_INVALID",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "CONFIRMATION_STALE",
  "CART_EMPTY",
  "RESTAURANT_CLOSED",
  "GUARDRAIL_VIOLATION",
  "MAX_TOTAL_EXCEEDED",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractUserText(message: GenieUIMessage): string {
  const chunks: string[] = [];
  for (const part of message.parts) {
    if (part.type === "text" && typeof part.text === "string") {
      chunks.push(part.text);
    }
  }
  return chunks.join(" ").trim();
}

function extractAssistantText(messages: GenieUIMessage[]): string {
  const chunks: string[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "text" && typeof part.text === "string") {
        chunks.push(part.text);
      }
    }
  }
  return chunks.join(" ").trim();
}

function getToolPartInfo(
  part: unknown,
): { toolName: string; state: string; output: unknown; errorText?: string } | null {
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
  return {
    toolName,
    state: typeof part.state === "string" ? part.state : "",
    output: part.output,
    ...(typeof part.errorText === "string" ? { errorText: part.errorText } : {}),
  };
}

function buildTurns(messages: GenieUIMessage[]): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  let current: ConversationTurn | null = null;
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (message === undefined) {
      continue;
    }
    if (message.role === "user") {
      current = {
        userIndex: i,
        userText: extractUserText(message),
        assistantMessages: [],
      };
      turns.push(current);
    } else if (message.role === "assistant" && current !== null) {
      current.assistantMessages.push(message);
    }
  }
  return turns;
}

export function isClearConfirmation(rawText: string): boolean {
  const text = rawText.trim();
  if (text.length === 0) {
    return false;
  }
  if (NON_CONFIRMATION_PATTERN.test(text)) {
    return false;
  }
  return AFFIRMATIVE_START_PATTERN.test(text);
}

export function hasOverBudgetConfirmation(rawText: string): boolean {
  if (!isClearConfirmation(rawText)) {
    return false;
  }
  return OVER_BUDGET_CONFIRMATION_PATTERN.test(rawText);
}

export function hasExtraConfirmation(
  rawText: string,
  totalRupees: number | null = null,
): boolean {
  if (!isClearConfirmation(rawText)) {
    return false;
  }
  if (EXTRA_CONFIRMATION_PATTERN.test(rawText)) {
    return true;
  }
  if (totalRupees !== null && Number.isFinite(totalRupees) && totalRupees > 2000) {
    const plain = String(Math.round(totalRupees));
    const formatted = Math.round(totalRupees).toLocaleString("en-IN");
    const exactTotalPattern = new RegExp(
      `(?:rs\\.?|inr|₹)?\\s*(?:${escapeRegExp(plain)}|${escapeRegExp(formatted)})\\b`,
      "i",
    );
    if (exactTotalPattern.test(rawText)) {
      return true;
    }
  }
  return false;
}

function assistantAskedForPendingAcknowledgements(
  assistantMessages: GenieUIMessage[],
  preview: ActivePreviewSnapshot,
): boolean {
  const text = extractAssistantText(assistantMessages);
  if (text.length === 0) {
    return false;
  }
  const asksOverBudget =
    preview.overBudget && /\bbudget\b/i.test(text);
  const asksExtra =
    preview.requiresExtraConfirmation &&
    /(?:2,?000|extra\s+confirmation|second\s+confirmation|confirm\s+again|high[- ]value|large\s+order)/i.test(
      text,
    );
  return asksOverBudget || asksExtra;
}

function findActivePreview(
  previousTurns: ConversationTurn[],
): { preview: ActivePreviewSnapshot | null; confirmingUserTexts: string[] } {
  let activePreview: ActivePreviewSnapshot | null = null;
  let allSubsequentUsersConfirmed = true;
  const confirmingUserTexts: string[] = [];

  for (let turnIndex = 0; turnIndex < previousTurns.length; turnIndex += 1) {
    const turn = previousTurns[turnIndex];
    if (turn === undefined) {
      continue;
    }

    if (activePreview !== null) {
      if (isClearConfirmation(turn.userText)) {
        confirmingUserTexts.push(turn.userText);
      } else {
        allSubsequentUsersConfirmed = false;
      }
    }

    let sawRetryablePlaceError = false;
    let sawToolPreview = false;

    for (const message of turn.assistantMessages) {
      for (const part of message.parts) {
        const info = getToolPartInfo(part);
        if (
          info === null ||
          (info.state !== "output-available" && info.state !== "output-error")
        ) {
          continue;
        }
        const normalized = normalizeToolResult(info.output, info.errorText);

        if (info.toolName === "preview_order") {
          if (
            !normalized.isError &&
            isRecord(normalized.data) &&
            normalized.data.ok === true &&
            typeof normalized.data.confirmation_id === "string" &&
            normalized.data.confirmation_id.length > 0
          ) {
            const pricing = isRecord(normalized.data.pricing)
              ? normalized.data.pricing
              : null;
            const totalRupees =
              pricing !== null && typeof pricing.total_rupees === "number"
                ? pricing.total_rupees
                : null;
            activePreview = {
              confirmationId: normalized.data.confirmation_id,
              overBudget:
                normalized.data.over_budget !== null &&
                normalized.data.over_budget !== undefined,
              requiresExtraConfirmation:
                normalized.data.requires_extra_confirmation === true,
              totalRupees,
              previewTurnIndex: turnIndex,
              lastShownTurnIndex: turnIndex,
            };
            allSubsequentUsersConfirmed = true;
            confirmingUserTexts.length = 0;
            sawToolPreview = true;
          } else {
            activePreview = null;
            confirmingUserTexts.length = 0;
          }
          continue;
        }

        if (info.toolName === "add_to_cart" && !normalized.isError) {
          activePreview = null;
          confirmingUserTexts.length = 0;
          continue;
        }

        if (info.toolName === "place_order") {
          if (!normalized.isError) {
            activePreview = null;
            confirmingUserTexts.length = 0;
            continue;
          }
          const code = normalized.error?.code;
          if (code !== undefined && CONFIRMATION_CLEARING_ERRORS.has(code)) {
            activePreview = null;
            confirmingUserTexts.length = 0;
            continue;
          }
          if (
            code === "EXTRA_CONFIRMATION_REQUIRED" ||
            code === "OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED"
          ) {
            sawRetryablePlaceError = true;
          }
        }
      }
    }

    if (
      activePreview !== null &&
      !sawToolPreview &&
      (sawRetryablePlaceError ||
        assistantAskedForPendingAcknowledgements(
          turn.assistantMessages,
          activePreview,
        ))
    ) {
      activePreview.lastShownTurnIndex = turnIndex;
    }
  }

  if (activePreview === null || !allSubsequentUsersConfirmed) {
    return { preview: null, confirmingUserTexts: [] };
  }
  return { preview: activePreview, confirmingUserTexts };
}

export function checkPlaceOrderGate(
  messages: GenieUIMessage[],
  input: unknown,
  turnContext: TurnGateContext = {
    previewCalledThisTurn: false,
    cartMutatedThisTurn: false,
    placeSucceededThisTurn: false,
  },
): ConfirmationGateDecision {
  if (turnContext.previewCalledThisTurn) {
    return {
      allowed: false,
      error: {
        code: "CONFIRMATION_REQUIRED",
        message:
          "Cannot call place_order in the same turn as preview_order. Show the preview and wait for the user's confirmation in a new message.",
        next_step:
          "Show the full order preview including restaurant, items, total, ETA, warnings, and confirmation_id, then stop and ask the user to confirm.",
      },
    };
  }

  if (turnContext.cartMutatedThisTurn) {
    return {
      allowed: false,
      error: {
        code: "CONFIRMATION_STALE",
        message:
          "The cart was modified in this turn. Call preview_order again and wait for the user's explicit confirmation in a new message.",
        next_step:
          "Call preview_order to generate a fresh confirmation_id, show the updated preview, and stop to wait for the user's confirmation.",
      },
    };
  }

  if (turnContext.placeSucceededThisTurn) {
    return {
      allowed: false,
      error: {
        code: "CONFIRMATION_USED",
        message: "An order was already placed in this turn.",
        next_step: "Use track_order to check the placed order status.",
      },
    };
  }

  const lastMessage = messages[messages.length - 1];
  if (lastMessage === undefined || lastMessage.role !== "user") {
    return {
      allowed: false,
      error: {
        code: "CONFIRMATION_REQUIRED",
        message:
          "place_order requires a fresh confirming user message at the end of the conversation.",
        next_step:
          "Show the order preview and wait for the user to reply with an explicit confirmation.",
      },
    };
  }

  const turns = buildTurns(messages);
  if (turns.length < 2) {
    return {
      allowed: false,
      error: {
        code: "CONFIRMATION_REQUIRED",
        message:
          "No order preview was shown in a previous turn before this confirmation.",
        next_step:
          "Call preview_order first, show the preview to the user, and wait for their explicit confirmation in the next turn.",
      },
    };
  }

  const currentTurn = turns[turns.length - 1];
  const previousTurns = turns.slice(0, -1);
  if (currentTurn === undefined || !isClearConfirmation(currentTurn.userText)) {
    return {
      allowed: false,
      error: {
        code: "CONFIRMATION_REQUIRED",
        message:
          "The latest user message does not clearly confirm the shown order preview.",
        next_step:
          "Do not place the order. Address the user's feedback, refusal, or requested change; if the cart changes, call preview_order again and ask for confirmation.",
      },
    };
  }

  const { preview, confirmingUserTexts } = findActivePreview(previousTurns);
  const lastPreviousTurnIndex = previousTurns.length - 1;
  if (
    preview === null ||
    preview.lastShownTurnIndex !== lastPreviousTurnIndex
  ) {
    return {
      allowed: false,
      error: {
        code: "CONFIRMATION_REQUIRED",
        message:
          "No active order preview was shown in the immediately preceding turn for this confirmation.",
        next_step:
          "Call preview_order, show the full preview to the user, and wait for their explicit confirmation in the next turn.",
      },
    };
  }

  const inputRecord = isRecord(input) ? input : {};
  const confirmationId =
    typeof inputRecord.confirmation_id === "string"
      ? inputRecord.confirmation_id
      : "";
  if (confirmationId !== preview.confirmationId) {
    return {
      allowed: false,
      error: {
        code: "CONFIRMATION_INVALID",
        message:
          "confirmation_id does not match the active order preview shown in the previous turn.",
        next_step:
          "Call preview_order again and wait for the user's explicit confirmation of the new preview before calling place_order.",
      },
    };
  }

  const allConfirmations = [...confirmingUserTexts, currentTurn.userText];
  const userConfirmedOverBudget = allConfirmations.some((text) =>
    hasOverBudgetConfirmation(text),
  );
  const userConfirmedExtra = allConfirmations.some((text) =>
    hasExtraConfirmation(text, preview.totalRupees),
  );

  const missing: string[] = [];
  if (
    (preview.overBudget || inputRecord.over_budget_acknowledged === true) &&
    (!userConfirmedOverBudget ||
      (preview.overBudget && inputRecord.over_budget_acknowledged !== true))
  ) {
    missing.push("over_budget_acknowledged");
  }

  if (
    (preview.requiresExtraConfirmation &&
      (allConfirmations.length < 2 ||
        !userConfirmedExtra ||
        inputRecord.extra_confirmation !== true)) ||
    (inputRecord.extra_confirmation === true && !userConfirmedExtra)
  ) {
    missing.push("extra_confirmation");
  }

  if (missing.length > 0) {
    const needsBudget = missing.includes("over_budget_acknowledged");
    const needsExtra = missing.includes("extra_confirmation");
    const prompts: string[] = [];
    if (needsBudget) {
      prompts.push(
        "explicitly confirm in their own words that they accept going over their budget",
      );
    }
    if (needsExtra) {
      prompts.push(
        "separately confirm in their own words that they want to place an order above Rs 2,000",
      );
    }
    return {
      allowed: false,
      error: {
        code: needsExtra
          ? "EXTRA_CONFIRMATION_REQUIRED"
          : "OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED",
        message: `Cannot place order yet: the user must ${prompts.join(" and ")}.`,
        next_step: `Do not set unconfirmed flags. Ask the user to ${prompts.join(" and ")}, then retry place_order with the same confirmation_id after they agree.`,
        missing_acknowledgements: missing,
      },
    };
  }

  return { allowed: true, preview };
}

export function toMcpGateErrorResult(error: ConfirmationGateFailure) {
  const payload = { ok: false as const, error };
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: payload as unknown as Record<string, unknown>,
  };
}

export function wrapToolsWithConfirmationGate<
  TTools extends Record<string, unknown>,
>(tools: TTools, messages: GenieUIMessage[]): TTools {
  const turnContext: TurnGateContext = {
    previewCalledThisTurn: false,
    cartMutatedThisTurn: false,
    placeSucceededThisTurn: false,
  };

  const wrapped: Record<string, unknown> = { ...tools };

  const previewTool = tools.preview_order;
  if (isRecord(previewTool) && typeof previewTool.execute === "function") {
    const originalExecute = previewTool.execute;
    wrapped.preview_order = {
      ...previewTool,
      execute: async (input: unknown, options: unknown) => {
        turnContext.previewCalledThisTurn = true;
        return originalExecute.call(previewTool, input, options);
      },
    };
  }

  const addToCartTool = tools.add_to_cart;
  if (isRecord(addToCartTool) && typeof addToCartTool.execute === "function") {
    const originalExecute = addToCartTool.execute;
    wrapped.add_to_cart = {
      ...addToCartTool,
      execute: async (input: unknown, options: unknown) => {
        turnContext.cartMutatedThisTurn = true;
        return originalExecute.call(addToCartTool, input, options);
      },
    };
  }

  const placeOrderTool = tools.place_order;
  if (isRecord(placeOrderTool) && typeof placeOrderTool.execute === "function") {
    const originalExecute = placeOrderTool.execute;
    wrapped.place_order = {
      ...placeOrderTool,
      execute: async (input: unknown, options: unknown) => {
        const decision = checkPlaceOrderGate(messages, input, turnContext);
        if (!decision.allowed) {
          return toMcpGateErrorResult(decision.error);
        }
        const result = await originalExecute.call(placeOrderTool, input, options);
        const normalized = normalizeToolResult(result);
        if (!normalized.isError) {
          turnContext.placeSucceededThisTurn = true;
        }
        return result;
      },
    };
  }

  return wrapped as TTools;
}
