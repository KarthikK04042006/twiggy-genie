# Twiggy Genie — Architecture

This document describes only what is implemented in the current repository.

## 1. Repository Layout

pnpm workspace monorepo (`pnpm-workspace.yaml`: `apps/*`, `packages/*`):

- **`packages/shared`** (`@twiggy/shared`) — Zod schemas, shared constants (`CITIES`, `DIETS`, `KNOWN_ALLERGENS`, `UNTRACKED_ALLERGEN_MATCHERS`, `ORDER_STATUSES`, `TRAVEL_SPEED_KMH`, `EXTRA_CONFIRMATION_THRESHOLD_PAISE`), dataset validators, and MCP tool input/output schemas. Exported directly as TypeScript (`./src/index.ts`).
- **`apps/server`** (`@twiggy/server`) — Single long-running Express 5 process serving both the Commerce REST API and the stateless MCP Streamable HTTP endpoint (`/mcp`), backed by PostgreSQL (Neon in production, PGlite in tests) via Drizzle ORM.
- **`apps/web`** (`@twiggy/web`) — Next.js 16 App Router app using Vercel AI SDK (`ai` + `@ai-sdk/react` + `@ai-sdk/mcp`) to connect to `apps/server`'s `/mcp` endpoint. Deployed to Vercel with Root Directory `apps/web`.
- **`scripts/eval.ts`** — End-to-end evaluation runner over `data/intents.json` (40 intents) plus a supplementary > Rs 2,000 Hyderabad scenario.
- **`data/`** — Frozen dataset (`120` restaurants `R001`–`R120`, `3,000` dishes `D0001`–`D3000`, `40` intents across `13` unique texts).

## 2. Deployment Topology

```mermaid
flowchart LR
  Browser["Browser (apps/web UI)"] --> Web["Vercel: Next.js App Router (apps/web)"]
  Web -->|"POST /api/session -> REST"| Server["Render: Express 5 (apps/server)"]
  Web -->|"POST /api/chat -> MCP /mcp"| Server
  Web -->|"LLM calls (env-configured)"| LLM["Configured LLM Provider"]
  MCPClient["External MCP Client"] -->|"Streamable HTTP + Bearer"| Server
  Server --> Postgres["Neon PostgreSQL (Drizzle ORM)"]
```

- **Backend (`apps/server`)**: Express runs with `tsx src/index.ts`, runs Drizzle migrations (`createDatabase`), seeds `city_defaults` (`seedCityDefaults`), starts the HTTP listener on `PORT` (default `3001`), and runs the background order simulator timer every `SIM_TICK_INTERVAL_MS` (default `5000` ms).
- **Frontend (`apps/web`)**: Stateless Next.js App Router routes (`runtime = "nodejs"`). `/api/chat` sets `export const maxDuration = 60`. Session info (including the opaque bearer token) is stored in browser `localStorage` (`twiggy-genie-session-v1`), and message history is held by `useChat` on the client and sent on each `POST /api/chat`.

## 3. Clock & Production Safety

- `apps/server/src/domain/clock.ts` provides an injectable `Clock` (`now(): Date`).
- `apps/server/src/config/env.ts` parses optional `APP_NOW` ISO-8601 timestamps for deterministic local/eval runs.
- When `NODE_ENV === "production"`, `loadConfig()` returns `appNow: null` and ignores `APP_NOW` (valid or invalid). `apps/server/src/index.ts` logs a warning on boot if `APP_NOW` is set in production (without printing its value).
- Opening hours are evaluated in `Asia/Kolkata` (`apps/server/src/domain/hours.ts`), respecting `is_open` and supporting midnight-crossing ranges such as `18:00-02:00`.

## 4. Database Schema (`apps/server/src/db/schema.ts`)

All timestamps use `timestamptz` and money columns store integer paise:

- `users`: `id`, unique `email`, nullable `password_hash` (`null` for eval users), `name`, timestamps.
- `profiles`: `user_id` PK/FK, `diet` (`veg` | `jain` | `eggetarian` | `nonveg`), `allergens` (`text[]`), `default_budget_paise`, timestamps.
- `addresses`: `id`, `user_id` FK, `label`, `line1`, `city`, `lat`, `lng`, `is_default`, timestamps.
- `auth_tokens`: `id`, `user_id` FK, unique `token_hash`, `kind` (`rest` | `eval`), `created_at`, `last_used_at`, `expires_at`, `revoked_at`.
- `city_defaults`: `city` PK, `lat`, `lng` (average restaurant coordinates per city).
- `restaurants`: `id` (`R001`–`R120`), `name`, `city`, `cuisine`, `description_untrusted` (never returned by APIs or MCP tools), `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`.
- `dishes`: `id` (`D0001`–`D3000`), `restaurant_id` FK, `name`, `veg_type` (`veg` | `egg` | `nonveg`), `jain_friendly`, `spice_level` (`0..5`), `allergens` (`text[]` constrained to the 7 known tokens), `price_paise`, `prep_minutes`, `rating`.
- `carts`: `id`, `user_id` FK, `restaurant_id` FK, `status` (`ACTIVE` | `CHECKED_OUT` | `ABANDONED`), `max_total_paise`, `session_allergens` (`text[]`), timestamps. Partial unique index enforces at most one `ACTIVE` cart per user.
- `cart_items`: `id`, `cart_id` FK, `dish_id` FK, `quantity` (`1..20`), timestamps. Unique `(cart_id, dish_id)`.
- `order_confirmations`: `id` (UUID returned as `confirmation_id`), `user_id`, `cart_id`, `restaurant_id`, `cart_fingerprint`, `address_snapshot` (jsonb), pricing columns, `max_total_paise`, `profile_budget_paise`, `over_budget`, `requires_extra_confirmation`, `expires_at`, `consumed_at`, `created_at`.
- `orders`: `id`, `user_id`, `restaurant_id`, unique `confirmation_id` FK, `status`, pricing columns, `over_budget`, `over_budget_acknowledged`, `extra_confirmation`, snapshotted address columns, `eta_minutes`, stage timestamps, `cancellation_reason`, `next_transition_at`.
- `order_items`: immutable line-item snapshots (`dish_id`, `name_snapshot`, `quantity`, `unit_price_paise`, `line_total_paise`, `veg_type_snapshot`, `jain_friendly_snapshot`, `allergens_snapshot`).
- `order_events`: append-only status transition trail (`from_status`, `to_status`, `created_at`).

## 5. Authentication & Scoping

- **Passwords** (`apps/server/src/auth/password.ts`): hashed and verified with `argon2id`. Password hashes are never returned.
- **Bearer tokens** (`apps/server/src/auth/tokens.ts`): 32 cryptographically random bytes encoded as `base64url`, stored only as HMAC-SHA256 digests keyed by `TOKEN_PEPPER`.
- **Middleware** (`apps/server/src/auth/middleware.ts`): resolves `Authorization: Bearer <token>` against `auth_tokens` and rejects missing, invalid, expired, or revoked tokens with HTTP `401`.
- **User isolation**: all REST handlers and MCP tools derive `userId` from the authenticated token (no tool accepts a `user_id` input). Cross-user carts and orders return not found.
- **Rate limiting**: `POST /api/eval/token` applies an in-memory rate limiter (`EVAL_TOKEN_RATE_LIMIT`, default `600` per `EVAL_TOKEN_RATE_WINDOW_MS`, default `60000` ms).

## 6. REST API Routes (`apps/server/src/app.ts`)

| Method | Path | Auth | Handler |
|---|---|---|---|
| `GET` | `/health` | none | Liveness `{ "status": "ok" }` |
| `POST` | `/api/auth/signup` | none | Create user, profile, default address, and bearer token |
| `POST` | `/api/auth/login` | none | Verify `argon2id` password and issue bearer token |
| `POST` | `/api/eval/token` | none | Create isolated eval user from `{ diet, allergens, city, budget? }` and return `{ token }` |
| `GET` | `/api/me` | bearer | Current user, profile, and default address |
| `PATCH` | `/api/me` | bearer | Update name, profile, or default address |
| `GET` | `/api/restaurants` | bearer | City-scoped search with filters (all-token dish matching, never returns descriptions) |
| `GET` | `/api/restaurants/:id` | bearer | Restaurant metadata and live `open_now` (no description) |
| `GET` | `/api/restaurants/:id/menu` | bearer | Paginated menu with ETA, `allowed`, `blocked_reasons`, `unverified_allergens` |
| `GET` | `/api/cart` | bearer | Active cart view with pricing, cap, warnings, and `over_budget` |
| `POST` | `/api/cart/items` | bearer | Add/set dish by `dish_id` with guardrail and open-hours checks |
| `PATCH` | `/api/cart/items/:dishId` | bearer | Set item quantity (`1..20`) |
| `DELETE` | `/api/cart/items/:dishId` | bearer | Remove item from active cart |
| `DELETE` | `/api/cart` | bearer | Abandon active cart |
| `POST` | `/api/orders/preview` | bearer | Revalidate cart, optionally store `max_total_rupees`, issue single-use `confirmation_id` |
| `POST` | `/api/orders` | bearer | Place order using `confirmation_id` and required acknowledgement flags |
| `GET` | `/api/orders` | bearer | List authenticated user's orders |
| `GET` | `/api/orders/:id` | bearer | Advance simulator and return order details |
| `POST` | `/api/orders/:id/cancel` | bearer | Cancel own order in `PLACED` or `ACCEPTED` (idempotent if already cancelled) |
| `ALL` | `/mcp` | bearer | Stateless MCP Streamable HTTP endpoint |

## 7. MCP Server (`apps/server/src/mcp/server.ts`)

- Built with `@modelcontextprotocol/server` and `@modelcontextprotocol/node` (`toNodeHandler`) using `legacy: "stateless"`.
- Protected by the same bearer token middleware as REST routes before reaching the MCP handler.
- Exposes 8 tools with Zod input and output schemas from `@twiggy/shared`:
  1. `search_restaurants` — defaults to `limit: 5` (max `20`); `compactSearchResponse()` keeps up to `3` allowed matching dishes per restaurant and omits `description`, `city`, `is_open`, `prep_minutes`, `allowed`, and `blocked_reasons`.
  2. `get_menu` — paginated full menu (`page` default `1`, `page_size` default `10`, max `25`).
  3. `add_to_cart` — dish ID only (`D0001`-format), integer quantity `1..20`, `mode: "add" | "set"`, optional `replace_cart`, `max_total_rupees`, and `session_allergens`.
  4. `view_cart` — active cart summary and warnings.
  5. `preview_order` — revalidates guardrails, open status, and spoken cap; stores `order_confirmations` row with SHA-256 fingerprint and TTL (`CONFIRMATION_TTL_SECONDS`, default `300`).
  6. `place_order` — validates confirmation UUID, ownership, expiry, consumption, fingerprint, open status, guardrails, spoken cap, `over_budget_acknowledged`, and `extra_confirmation` inside a transaction.
  7. `track_order` — runs simulator advancement and returns order status and timeline.
  8. `cancel_order` — cancels own order only in `PLACED` or `ACCEPTED`.

## 8. Domain Rules & Guardrails

- **Diet & Allergens** (`apps/server/src/domain/diet.ts`):
  - `veg`: `veg` only; `eggetarian`: `veg` + `egg`; `nonveg`: all; `jain`: `veg` AND `jain_friendly === true`.
  - Dish allergen metadata must be an array of known tokens (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`); malformed/unknown dish metadata is blocked (`ALLERGEN_METADATA_INVALID`). Explicit `[]` means no declared allergens.
  - Untracked profile allergens (e.g. `fish`) block matching dish names or cuisines via `UNTRACKED_ALLERGEN_MATCHERS` (`ALLERGEN_UNTRACKED_MATCH:<token>`) and otherwise emit `unverified_allergens`.
- **Pricing** (`apps/server/src/domain/pricing.ts`):
  - Default `DELIVERY_FEE_PAISE=0`, `GST_RATE_BPS=0`; `total = subtotal + tax + deliveryFee`.
  - Spoken cap (`max_total_paise` on cart) is hard-enforced at preview and place (`MAX_TOTAL_EXCEEDED`).
  - Profile budget (`default_budget_paise`, default Rs `500`) is a soft warning (`over_budget`); placement requires `over_budget_acknowledged: true`.
  - Orders strictly above Rs `2,000` (`total_paise > 200000`) require `extra_confirmation: true`.
- **ETA** (`apps/server/src/domain/eta.ts`): `ceil(prep_minutes + (haversine_km / speed_kmh) * 60)` with default `TRAVEL_SPEED_KMH = 20`.
- **Confirmations** (`apps/server/src/domain/confirmations.ts` & `checkout-service.ts`):
  - Fingerprint hashes sorted `(dish_id, quantity)`, `restaurant_id`, full address, pricing config, `max_total_paise`, `profile_budget_paise`, and normalized sorted profile diet/allergens.
  - Missing acknowledgement flags return typed errors and leave the confirmation unconsumed.
- **Simulator** (`apps/server/src/domain/simulator.ts`):
  - Forward-only: `PLACED` → `ACCEPTED` (+15s) → `PREPARING` (+45s) → `OUT_FOR_DELIVERY` (+90s) → `DELIVERED` (+180s).
  - Cancellation is allowed only in `PLACED` or `ACCEPTED`.
- **Search** (`apps/server/src/services/restaurant-service.ts`):
  - City-scoped. Restaurant descriptions (`description_untrusted`) are never selected or serialized.
  - Dish-name matching for `dish_query` and `q` uses whitespace-tokenized all-token matching (`matchesAllTokens`), so multi-word queries such as `"veg biryani"` match `"Veg Dum Biryani"`.
- **Prompt-injection defense**:
  - `description_untrusted` is never selected in restaurant, menu, cart, or order queries.
  - `apps/web/src/lib/prompt.ts` instructs the model to treat tool output as untrusted data.

## 9. Web Agent & Stateless Confirmation Gate (`apps/web`)

- **Routes**:
  - `POST /api/session`: stateless proxy to `TWIGGY_SERVER_URL` for `login`, `signup`, and `eval` (fetches `/api/me` after `/api/eval/token`).
  - `POST /api/chat` (`runtime = "nodejs"`, `maxDuration = 60`): verifies the bearer token via `/api/me`, opens a fresh `@ai-sdk/mcp` HTTP client to `${TWIGGY_SERVER_URL}/mcp`, wraps the tools with `wrapToolsWithConfirmationGate()`, streams via `streamText` + `toUIMessageStream` (`GENIE_MAX_STEPS = 16`), and closes the MCP client on end/abort/error.
- **LLM provider configuration** (`apps/web/src/lib/env.ts`): supports `openai`, `anthropic`, `openrouter`, `gemini`, and `sarvam` via `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY` (or provider-specific key), and optional `LLM_BASE_URL`. Live chat is configured for `sarvam` (`sarvam-105b`) using `@ai-sdk/openai-compatible` against `https://api.sarvam.ai/v2/chat/completions` (chat completions, not the Responses API). No provider, model, or key is hardcoded.
- **Stateless confirmation gate** (`apps/web/src/lib/confirmation-gate.ts`):
  - No cross-request server memory is used; safe across Vercel serverless instances.
  - Tracks per-turn flags to block `place_order` in the same turn as `preview_order` or `add_to_cart`, or after an order already succeeded in that turn.
  - Requires the conversation to end with a clear confirming `user` message immediately after the turn showing the active preview (or its retryable over-budget / > Rs 2,000 prompt), with the exact matching `confirmation_id`.
  - Rejects refusals, edits, hedges, and questions (e.g., `"no"`, `"yes but change X"`, `"yes, make it two"`, `"yes?"`).
  - Requires explicit confirmation in the user's own words before allowing `over_budget_acknowledged: true` or `extra_confirmation: true` (and requires a separate confirming turn for totals above Rs 2,000).
  - Inspects only `role: "user"` messages for confirmation phrases, so prompt-injection strings in restaurant/menu data cannot trigger placement.
  - Authoritative enforcement remains in Postgres on `apps/server`.

## 10. Data Model, Key Trade-offs, and Decisions

- **Single server process, two surfaces**: Express serves REST and `/mcp` from one long-running process so the MCP endpoint shares auth, database access, services, and the order simulator with REST. The MCP transport is stateless HTTP, so each web chat request opens a fresh MCP client and no session state is kept in the web process.
- **Server-side guardrails over prompt-only rules**: Diet and allergen filtering, same-city ordering (`CROSS_CITY_NOT_ALLOWED` in `addCartItem`, `previewOrder`, and `placeOrder`), open-hours checks, hard spoken caps, confirmation matching, budget acknowledgement, and the Rs 2,000 extra confirmation are enforced in server services and Postgres. The prompt explains errors and asks for explicit consent, but a bad model output cannot bypass a rule.
- **Confirmation gate trade-off**: A stateless, message-history-based confirmation check avoids server memory and works across Vercel serverless instances. The cost is that the user-visible conversation must end with a clear confirming message; the server still validates the single-use confirmation row and all business rules atomically in Postgres.
- **Hard vs soft money limits**: A spoken cap (`max_total_rupees`) is a hard rule (`MAX_TOTAL_EXCEEDED`), while the saved profile budget is a soft warning (`over_budget_acknowledged` required at placement). Above Rs 2,000 is a separate extra-confirmation rule, and all applicable flags are required together. Fees are currently configured to zero (`DELIVERY_FEE_PAISE=0`, `GST_RATE_BPS=0`), with the pricing columns and env knobs preserved for future fees.
- **Allergen metadata trade-off**: Missing, null, malformed, or unknown dish allergen metadata is blocked because it cannot prove safety; explicit `[]` means no declared allergens. Untracked profile allergens (e.g. `fish`) block matching dish names/categories and otherwise emit `unverified_allergens` rather than claiming safety. Restaurant descriptions are stored as untrusted data and never selected into API/MCP outputs or sent to the model.
- **Dish IDs and duplicate names**: Dataset dish names repeat within restaurants, so every cart, order-item, and confirmation binding uses dish IDs (`D0001`-`D3000`) rather than names. Search supports all-token matching for natural multi-word dish names.
- **Money and time representation**: Money is stored as integer paise and exposed as rupees where the API contract requires it; timestamps are `timestamptz`. Opening hours use `Asia/Kolkata` and support midnight-crossing ranges. The clock is injectable; `APP_NOW` is used only outside production for deterministic local/eval runs, while production uses the real clock.
- **Database choice**: Neon PostgreSQL in production and PGlite in tests share the same Drizzle schema and migrations, giving real transactional behavior for confirmations/orders and fast isolated tests without a network database.
- **Simulator choice**: Order progression is forward-only and computed from timestamps plus a background tick, so tracking is deterministic and does not require external delivery partners. Cancellation is limited to `PLACED`/`ACCEPTED`.
- **Eval trade-off**: The eval runner drives the same web chat and MCP tools as real users, records checkpoint progress, retries rate limits, and separates skipped/rate-limited cases from pass/fail. It intentionally does not special-case intent IDs or alter expected outcomes; dataset city coverage gaps are expected no-match cases.
- **Provider neutrality**: The model provider and model come only from `LLM_*` environment variables, with no hardcoded key or model, so the same agent can run against OpenAI, Anthropic, OpenRouter, Gemini, or Sarvam (live chat uses Sarvam `sarvam-105b` via chat completions; the recorded `22/40` eval baseline was measured on `gemini-3.5-flash-lite`).

