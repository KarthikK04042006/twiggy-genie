"use client";

import { useState, type FormEvent } from "react";
import { CITIES, DIETS, KNOWN_ALLERGENS } from "@twiggy/shared";

export interface SessionProfile {
  diet: string;
  allergens: string[];
  default_budget_rupees: number;
}

export interface SessionAddress {
  line1: string;
  city: string;
}

export interface SessionInfo {
  token: string;
  user: {
    id?: string;
    name?: string | null;
    email?: string;
  };
  profile: SessionProfile;
  address?: SessionAddress | null;
}

type Mode = "login" | "signup" | "eval";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isSessionInfo(value: unknown): value is SessionInfo {
  if (!isRecord(value) || typeof value.token !== "string") {
    return false;
  }
  const user = value.user;
  const profile = value.profile;
  return (
    isRecord(user) &&
    isRecord(profile) &&
    typeof profile.diet === "string" &&
    Array.isArray(profile.allergens) &&
    typeof profile.default_budget_rupees === "number"
  );
}

function errorMessageFromResponse(data: unknown, status: number): string {
  if (isRecord(data) && isRecord(data.error)) {
    const message = data.error.message;
    if (typeof message === "string" && message.length > 0) {
      return message;
    }
  }
  if (isRecord(data) && typeof data.message === "string") {
    return data.message;
  }
  return `Request failed with status ${status}. Please try again.`;
}

function parseAllergens(raw: string): string[] {
  const tokens = raw
    .split(/[,\n]/)
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
  return [...new Set(tokens)];
}

function parseBudget(
  raw: string,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: undefined };
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value <= 0 || value > 10_000_000) {
    return {
      ok: false,
      error: "Budget must be a whole number between 1 and 10,000,000 rupees.",
    };
  }
  return { ok: true, value };
}

export function SessionForm({
  onAuthenticated,
  initialMode = "login",
}: {
  onAuthenticated: (session: SessionInfo) => void;
  initialMode?: Mode;
}) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [diet, setDiet] = useState<string>("veg");
  const [allergensText, setAllergensText] = useState("");
  const [line1, setLine1] = useState("Home");
  const [city, setCity] = useState<string>("Bengaluru");
  const [budgetText, setBudgetText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const budget = parseBudget(budgetText);
    if (!budget.ok) {
      setError(budget.error);
      return;
    }
    const allergens = parseAllergens(allergensText);

    let payload: Record<string, unknown>;
    if (mode === "login") {
      payload = { email: email.trim(), password };
    } else if (mode === "signup") {
      payload = {
        email: email.trim(),
        password,
        ...(name.trim().length > 0 ? { name: name.trim() } : {}),
        diet,
        allergens,
        address: { line1: line1.trim(), city },
        ...(budget.value !== undefined ? { budget: budget.value } : {}),
      };
    } else {
      payload = {
        diet,
        allergens,
        city,
        ...(budget.value !== undefined ? { budget: budget.value } : {}),
      };
    }

    setBusy(true);
    try {
      const response = await fetch("/api/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: mode, payload }),
      });
      let data: unknown = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (!response.ok) {
        setError(errorMessageFromResponse(data, response.status));
        return;
      }
      if (!isSessionInfo(data)) {
        setError("The session response was invalid. Please try again.");
        return;
      }
      onAuthenticated(data);
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="session-card">
      <div className="session-tabs" role="tablist" aria-label="Session type">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "login"}
          className={mode === "login" ? "session-tab active" : "session-tab"}
          onClick={() => switchMode("login")}
        >
          Log in
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "signup"}
          className={mode === "signup" ? "session-tab active" : "session-tab"}
          onClick={() => switchMode("signup")}
        >
          Sign up
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "eval"}
          className={mode === "eval" ? "session-tab active" : "session-tab"}
          onClick={() => switchMode("eval")}
        >
          Try with a profile
        </button>
      </div>

      <form className="session-form" onSubmit={handleSubmit}>
        {mode === "login" && (
          <p className="session-hint">
            Welcome back. Log in to continue ordering with your saved diet and
            allergen profile.
          </p>
        )}
        {mode === "signup" && (
          <p className="session-hint">
            Create an account with your delivery address, diet, allergens and
            default budget.
          </p>
        )}
        {mode === "eval" && (
          <p className="session-hint">
            Creates a fresh user with these preferences and signs you in. Great
            for trying a specific diet or allergy without signing up.
          </p>
        )}

        {mode !== "eval" && (
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
            />
          </label>
        )}

        {mode !== "eval" && (
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              minLength={1}
              maxLength={200}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={
                mode === "signup" ? "At least 8 characters" : "Your password"
              }
            />
          </label>
        )}

        {mode === "signup" && (
          <label className="field">
            <span>
              Name <span className="optional">(optional)</span>
            </span>
            <input
              type="text"
              autoComplete="name"
              maxLength={100}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Your name"
            />
          </label>
        )}

        {mode !== "login" && (
          <>
            <div className="field-row">
              <label className="field">
                <span>Diet</span>
                <select
                  value={diet}
                  onChange={(event) => setDiet(event.target.value)}
                >
                  {DIETS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>City</span>
                <select
                  value={city}
                  onChange={(event) => setCity(event.target.value)}
                >
                  {CITIES.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="field">
              <span>Allergens</span>
              <input
                type="text"
                value={allergensText}
                onChange={(event) => setAllergensText(event.target.value)}
                placeholder="e.g. peanut, dairy, fish"
              />
              <small className="field-help">
                Comma separated. Known: {KNOWN_ALLERGENS.join(", ")}. Other
                allergens trigger unverified warnings.
              </small>
            </label>

            <label className="field">
              <span>
                Default budget in rupees <span className="optional">(optional)</span>
              </span>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                value={budgetText}
                onChange={(event) => setBudgetText(event.target.value)}
                placeholder="500"
              />
              <small className="field-help">
                Soft preference for warnings; leave blank to use Rs 500.
              </small>
            </label>
          </>
        )}

        {mode === "signup" && (
          <label className="field">
            <span>Delivery address line</span>
            <input
              type="text"
              autoComplete="street-address"
              required
              maxLength={200}
              value={line1}
              onChange={(event) => setLine1(event.target.value)}
              placeholder="Flat, building, street"
            />
            <small className="field-help">
              Delivery distance uses central coordinates for your city.
            </small>
          </label>
        )}

        {error !== null && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <button type="submit" className="primary-button" disabled={busy}>
          {busy
            ? "Please wait…"
            : mode === "login"
              ? "Log in"
              : mode === "signup"
                ? "Create account"
                : "Start with this profile"}
        </button>
      </form>
    </div>
  );
}
