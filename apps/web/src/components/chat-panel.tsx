"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { toToolPartView, type ToolPartView } from "../lib/chat-display";
import type { GenieUIMessage } from "../lib/chat-types";
import type { SessionInfo } from "./session-form";
import { ToolCard } from "./tool-cards";

const SUGGESTIONS = [
  "Find a veg biryani under Rs 300 in Bengaluru",
  "Show me a spicy open restaurant in Mumbai",
  "I want two masala dosas, not too expensive",
];

function MessageBubble({ message }: { message: GenieUIMessage }) {
  const isUser = message.role === "user";
  const rendered: ReactNode[] = [];
  let textBuffer = "";
  let toolIndex = 0;

  function flushText() {
    if (textBuffer.trim().length === 0) {
      textBuffer = "";
      return;
    }
    rendered.push(
      <div key={`text-${rendered.length}`} className="message-text">
        {textBuffer.trim()}
      </div>,
    );
    textBuffer = "";
  }

  for (const part of message.parts) {
    if (part.type === "text") {
      textBuffer += part.text;
      continue;
    }
    const view: ToolPartView | null = toToolPartView(part);
    if (view !== null) {
      flushText();
      const key = view.toolCallId.length > 0 ? view.toolCallId : `tool-${toolIndex}`;
      rendered.push(<ToolCard key={key} view={view} />);
      toolIndex += 1;
    }
  }
  flushText();

  const hasContent = rendered.length > 0;

  return (
    <article className={`message message-${isUser ? "user" : "assistant"}`}>
      <div className={`message-avatar ${isUser ? "avatar-user" : "avatar-genie"}`}>
        {isUser ? "You" : "Genie"}
      </div>
      <div className="message-body">
        {hasContent ? rendered : (
          <div className="message-text muted">
            {isUser ? "…" : "Working on it…"}
          </div>
        )}
      </div>
    </article>
  );
}

export function ChatPanel({ session }: { session: SessionInfo }) {
  const [prompt, setPrompt] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [transport] = useState(
    () =>
      new DefaultChatTransport<GenieUIMessage>({
        api: "/api/chat",
        headers: { Authorization: `Bearer ${session.token}` },
      }),
  );
  const { messages, sendMessage, status, error, stop, clearError } =
    useChat<GenieUIMessage>({ transport });

  const busy = status === "submitted" || status === "streaming";
  const hasMessages = messages.length > 0;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, status]);

  useEffect(() => {
    if (!busy) {
      inputRef.current?.focus();
    }
  }, [busy]);

  function sendText(raw: string) {
    const text = raw.trim();
    if (text.length === 0 || busy) {
      return;
    }
    setPrompt("");
    void sendMessage({ text });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sendText(prompt);
  }

  return (
    <div className="chat-shell">
      <div className="chat-scroll" aria-live="polite">
        {!hasMessages ? (
          <section className="chat-welcome">
            <div className="welcome-mark">TG</div>
            <h2>What are you hungry for?</h2>
            <p>
              Tell me a craving, a budget, or a restaurant. I will check real
              menus in your city, respect your diet and allergies, and show a
              cart preview before anything is ordered.
            </p>
            <div className="suggestion-list">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="suggestion-chip"
                  onClick={() => sendText(suggestion)}
                  disabled={busy}
                >
                  {suggestion}
                </button>
              ))}
            </div>
            <ul className="welcome-notes">
              <li>Your profile: {session.profile.diet} diet</li>
              <li>
                {session.profile.allergens.length > 0
                  ? `Allergens: ${session.profile.allergens.join(", ")}`
                  : "No allergens saved"}
              </li>
              <li>
                {session.address?.city
                  ? `Ordering in ${session.address.city}`
                  : "Address city will be used from your profile"}
              </li>
            </ul>
          </section>
        ) : (
          <div className="message-list">
            {messages.map((message) => (
              <MessageBubble key={message.id} message={message} />
            ))}
          </div>
        )}
        {busy && hasMessages && (
          <div className="thinking-indicator" role="status">
            <span className="thinking-dot" />
            <span className="thinking-dot" />
            <span className="thinking-dot" />
            <span>Genie is working…</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {error !== undefined && (
        <div className="chat-error" role="alert">
          <span>
            {error.message.length > 0
              ? error.message
              : "Something went wrong while talking to Genie."}
          </span>
          <button type="button" className="link-button" onClick={() => clearError()}>
            Dismiss
          </button>
        </div>
      )}

      <form className="composer" onSubmit={handleSubmit}>
        <textarea
          ref={inputRef}
          rows={1}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              sendText(prompt);
            }
          }}
          placeholder="Tell Genie what you'd like to order…"
          aria-label="Message Genie"
          maxLength={4000}
          disabled={status === "submitted"}
        />
        {busy ? (
          <button type="button" className="composer-button stop-button" onClick={() => stop()}>
            Stop
          </button>
        ) : (
          <button
            type="submit"
            className="composer-button send-button"
            disabled={prompt.trim().length === 0}
          >
            Send
          </button>
        )}
      </form>
      <p className="composer-hint">
        Enter sends, Shift+Enter adds a line. Press Stop or sign out to cancel a
        reply in progress. Genie always previews the cart and waits for your
        explicit yes before placing an order. You can also cancel an order from
        chat.
      </p>
    </div>
  );
}
