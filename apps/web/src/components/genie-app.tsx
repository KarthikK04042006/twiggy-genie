"use client";

import { useEffect, useState } from "react";
import { ChatPanel } from "./chat-panel";
import {
  isSessionInfo,
  SessionForm,
  type SessionInfo,
} from "./session-form";

const STORAGE_KEY = "twiggy-genie-session-v1";

function formatBudget(rupees: number): string {
  return `Rs ${rupees.toLocaleString("en-IN")}`;
}

function readStoredSession(): unknown {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === null ? null : JSON.parse(stored);
  } catch {
    return null;
  }
}

function removeStoredSession(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    return;
  }
}

function writeStoredSession(session: SessionInfo): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    return;
  }
}

export function GenieApp() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const stored = readStoredSession();
    if (stored !== null) {
      if (isSessionInfo(stored)) {
        setSession(stored);
      } else {
        removeStoredSession();
      }
    }
    setHydrated(true);
  }, []);

  function handleAuthenticated(next: SessionInfo) {
    setSession(next);
    writeStoredSession(next);
  }

  function handleSignOut() {
    setSession(null);
    removeStoredSession();
  }

  if (!hydrated) {
    return (
      <div className="boot-screen">
        <div className="brand brand-centered">
          <span className="brand-mark">TG</span>
          <div>
            <strong>Twiggy Genie</strong>
            <span>Ordering by conversation</span>
          </div>
        </div>
        <p className="muted">Loading your kitchen…</p>
      </div>
    );
  }

  if (session === null) {
    return (
      <main className="landing-shell">
        <section className="hero-panel">
          <div className="brand">
            <span className="brand-mark">TG</span>
            <div>
              <strong>Twiggy Genie</strong>
              <span>Ordering by conversation</span>
            </div>
          </div>
          <h1>Good food, one conversation away.</h1>
          <p className="hero-copy">
            Tell Genie what you are craving. It searches real restaurants and
            menus, respects your diet and allergies, and always shows a cart
            preview before anything is ordered.
          </p>
          <ul className="feature-list">
            <li>
              <strong>Guardrails that hold.</strong> Allergens and diet rules are
              checked by the server, not just suggested to the model.
            </li>
            <li>
              <strong>You stay in control.</strong> Nothing is placed until you
              review the preview and say yes. Orders above Rs 2,000 need an
              extra confirmation.
            </li>
            <li>
              <strong>From craving to doorstep.</strong> Track the live order
              journey from placed to delivered, or cancel while it is still
              possible.
            </li>
          </ul>
          <p className="hero-footnote">
            Currently serving Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and
            Pune.
          </p>
        </section>
        <section className="auth-panel" aria-label="Sign in or try a profile">
          <SessionForm onAuthenticated={handleAuthenticated} />
        </section>
      </main>
    );
  }

  const city = session.address?.city;
  const displayName = session.user.name?.trim();

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="brand brand-compact">
          <span className="brand-mark">TG</span>
          <div>
            <strong>Twiggy Genie</strong>
            <span>{displayName ? `Hello, ${displayName}` : "Ordering by conversation"}</span>
          </div>
        </div>
        <div className="header-meta">
          <span className="meta-chip">
            {session.profile.diet} diet
          </span>
          {city !== undefined && city.length > 0 && (
            <span className="meta-chip">{city}</span>
          )}
          <span className="meta-chip">
            {session.profile.allergens.length > 0
              ? `Avoids ${session.profile.allergens.join(", ")}`
              : "No allergens"}
          </span>
          <span className="meta-chip">
            Budget {formatBudget(session.profile.default_budget_rupees)}
          </span>
          <button type="button" className="ghost-button" onClick={handleSignOut}>
            Sign out
          </button>
        </div>
      </header>
      <ChatPanel session={session} />
    </main>
  );
}
