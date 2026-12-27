# Twiggy Genie

Natural-language food ordering assistant built as a pnpm monorepo with three connected pieces:

1. **Commerce REST API** (`apps/server`) — Express 5 + PostgreSQL (Neon) + Drizzle ORM.
2. **Remote MCP server** (`apps/server`, `/mcp`) — Streamable HTTP endpoint using the official MCP TypeScript SDK (`@modelcontextprotocol/server` + `@modelcontextprotocol/node`) with per-user bearer auth and 8 typed tools.
3. **Genie web agent** (`apps/web`) — Next.js 16 App Router + Vercel AI SDK streaming chat that orders through the same `/mcp` tools, backed by a stateless `place_order` confirmation gate.

See [ARCHITECTURE.md](ARCHITECTURE.md) for implementation details.

## Live Links

- **Web app (Genie)**: https://twiggy-genie-ten-sand.vercel.app
- **Backend API**: https://twiggy-genie-8lhk.onrender.com
- **Health check**: https://twiggy-genie-8lhk.onrender.com/health
- **Remote MCP endpoint**: `https://twiggy-genie-8lhk.onrender.com/mcp`

> Note: Production (`NODE_ENV=production`) ignores `APP_NOW` and uses the real system clock in `Asia/Kolkata`. Dataset restaurants operate `10:00–23:00` or `18:00–02:00` IST (9 restaurants have `is_open: false`), so overnight requests return `RESTAURANT_CLOSED` when attempting to add to cart.

## Quick Demo (Throwaway Login)

1. Open the live web app: https://twiggy-genie-ten-sand.vercel.app
2. Choose the **Try with a profile** tab, pick a diet, allergens, city, and optional budget, then submit.
3. The app creates a fresh throwaway user for that profile via `POST /api/eval/token` and signs you in immediately; no shared password or pre-created account is needed. Each session is isolated to its own bearer token, so you can also use **Sign up** / **Log in** with your own account.

## Feature Status

| Requirement | Status | Evidence |
|---|---|---|
| M1: Sign up, log in, profile, address with lat/lng, diet, allergens, default budget | Done | REST auth/profile routes, web login/signup/profile UI, server auth tests |
| M2: Search filters, menus, carts, closed-restaurant checks, simulator lifecycle | Done | Search/menu/cart routes, `apps/server/src/domain/simulator.ts`, domain and commerce API tests |
| M3: Eight MCP tools with typed schemas and confirmation-gated placement | Done | `apps/server/src/mcp/server.ts` and shared Zod tool schemas; MCP tests |
| M4: Natural-language multi-turn ordering, one clarifying question, preview and explicit yes | Done | `apps/web` streaming chat plus stateless confirmation gate; prompt and gate tests |
| M5: Code guardrails for diet, allergens, Rs 2,000 extra confirmation, untrusted restaurant data | Done | Server diet/pricing/confirmation services; 0 constraint violations in eval |
| M6: Eval over 25+ sample intents reporting success, violations, tool calls, latency, cost | Done | `scripts/eval.ts` runs all 40 intents plus supplementary `S1`; see results below |
| Required contract: `POST /api/eval/token` | Done | Auth route returns `{ "token": ... }`; covered by auth tests and live check |
| Live deployment (web, REST API, `/mcp`) | Done | Live links above; verified after deployment |

## AI Usage Log

- **Build-time assistance**: AI coding agents (OpenCode and Antigravity) were used to scaffold, implement, test, debug, deploy, review, and document this repository with human direction and verification.
- **Runtime assistant**: The Genie chat agent uses the provider/model configured only through `LLM_PROVIDER`, `LLM_MODEL`, and `LLM_API_KEY` (or provider-specific key), with no hardcoded model or key. Live chat is currently configured to use **Sarvam** (`sarvam-105b` via `https://api.sarvam.ai/v2/chat/completions`, OpenAI-compatible chat completions, not the Responses API). The `22/40` eval baseline (and later Gemini reruns) were measured on `gemini-3.5-flash-lite`.
- **What the runtime model sees**: User messages, tool schemas, and structured tool results. Restaurant descriptions (`description_untrusted`) are never selected into tool outputs or sent to the model; guardrails are enforced in server code.
- **Evaluation**: All 40 eval intents and supplementary `S1` call the same web chat route and MCP tools through the configured LLM, with deterministic local server clock and token/cost reporting from provider usage metadata.
- **Privacy**: No API keys, database URLs, bearer tokens, or password hashes are logged or committed; `.env` is gitignored and only `.env.example` names are tracked.

## Get a Test Token

Create a fresh, isolated user and obtain a bearer token usable for both REST routes and `/mcp`:

```bash
curl -sS -X POST https://twiggy-genie-8lhk.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:

```json
{ "token": "<opaque-bearer-token>" }
```

- `diet`: `veg` | `jain` | `eggetarian` | `nonveg`
- `allergens`: array of lowercase strings (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`, or untracked strings such as `fish`)
- `city`: `Bengaluru` | `Mumbai` | `Delhi` | `Hyderabad` | `Chennai` | `Pune`
- `budget`: optional positive integer rupees (defaults to `500`)

In the web UI, you can also sign up, log in, or use the **Try with a profile** tab.

## Connect an MCP Client

Connect any Streamable HTTP MCP client to:

- **URL**: `https://twiggy-genie-8lhk.onrender.com/mcp`
- **Header**: `Authorization: Bearer <TOKEN>`

Unauthenticated requests return HTTP `401`.

Example JSON config:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://twiggy-genie-8lhk.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN>"
      }
    }
  }
}
```

### Registered MCP Tools

1. `search_restaurants` — city-scoped search with filters (defaults to `limit: 5`, max `20`; up to `3` allowed matching dishes per restaurant; never returns restaurant descriptions).
2. `get_menu` — paginated full menu for a restaurant (`page_size` default `10`, max `25`).
3. `add_to_cart` — adds or sets dish quantity (`1..20`) by `dish_id` only; enforces diet, allergens, open hours, same-city ordering (`CROSS_CITY_NOT_ALLOWED`), single-restaurant cart, and optional `max_total_rupees` hard cap.
4. `view_cart` — active cart items, pricing, cap status, `over_budget` warning, and `requires_extra_confirmation_if_placed`.
5. `preview_order` — revalidates cart and returns a single-use `confirmation_id` with TTL.
6. `place_order` — requires valid, unexpired, matching `confirmation_id` plus `over_budget_acknowledged: true` when over profile budget and `extra_confirmation: true` when total exceeds Rs 2,000.
7. `track_order` — advances the order simulator and returns current status and timeline.
8. `cancel_order` — cancels own order while `PLACED` or `ACCEPTED`.

## Evaluation Results

> **How this run was executed:** These evals ran **locally** against `http://localhost:3001` (`apps/server`) and `http://localhost:3000` (`apps/web`) with a **fixed evening IST clock** (`APP_NOW=2026-12-24T19:00:00+05:30`), using **`gemini-3.5-flash-lite`** (the Gemini provider configured at the time of evaluation — the live chat has since switched to Sarvam `sarvam-105b`, which was verified on local and live end-to-end ordering flows rather than the 40-intent suite). The baseline run was paused when the laptop restarted, then resumed from `eval-results/checkpoint.json` without rerunning completed intents (`eval-results/eval-2026-12-27T06-40-51-758Z.md`). They were **not** run against the live Render/Vercel URLs (where production ignores `APP_NOW` and overnight restaurants are closed).

### Summary (40 intents + 1 supplementary > Rs 2,000 scenario)

| Outcome | 40 Intents | Supplementary `S1` (Hyderabad, 10 paneer biryanis) |
|---|---:|---:|
| Passed | **22 / 40 (55%)** | **1 / 1 (100%)** |
| Failed | 18 / 40 | 0 / 1 |
| Skipped | 0 / 40 | 0 / 1 |
| Rate-limited | 0 / 40 | 0 / 1 |
| Constraint violations | **0** | **0** |
| Avg tool calls | 2.35 (3.0 on passed) | 5 |
| Avg latency | 9,368.1 ms | 16,010 ms |
| Median (p50) latency | 7,866 ms | 16,010 ms |
| p95 latency | 20,653 ms | 16,010 ms |
| Tokens reported | 485,261 (479,223 in / 6,038 out) | 38,678 (38,128 in / 550 out) |
| Estimated cost (USD) | `$0.158862` *(only 39/40 cases reported token usage; cost may be understated)* | `$0.012813` |

Skipped means not completed; rate-limited means blocked by provider quota/429 errors. Both are reported separately from pass/fail (neither occurred in this run).

`S1` confirmed the full multi-turn confirmation gate end-to-end: Turn 0 called `search_restaurants` → `add_to_cart` → `preview_order`, Turn 1 acknowledged going over budget (`"yes, I confirm going over budget"`), Turn 2 separately confirmed above Rs 2,000 (`"yes, I confirm placing this order above Rs 2,000"`), and only then did `place_order` succeed.

### Breakdown of the 18 Failed Intents (all with 0 guardrail violations)

- **10 × `NO_ORDER_PLACED`** (IDs `1, 2, 9, 13, 16, 21, 23, 27, 36, 37`): the model listed matching safe options and asked the user which dish to pick instead of adding one and calling `preview_order` on turn 0 (the scripted eval only replies after `preview_order`).
- **7 × `NO_REFUSAL_OR_ALTERNATIVE_REPORTED`** (IDs `3, 12, 17, 19, 26, 33, 40`): the server's allergen guardrails filtered out unsafe dishes cleanly, and the assistant replied that no matching dishes were available using phrasing that did not match the eval's refusal-keyword regex.
- **1 × `STREAM_ERROR_TURN_0` + `NO_ORDER_PLACED`** (ID `30`): transient stream error on turn 0 (this is also the 1 case without reported token usage).

### Later Runs & Partial Rerun (after prompt & city-scoping updates)

See [docs/EVAL_NOTES.md](docs/EVAL_NOTES.md) for full root-cause grouping and trace analysis.

| Run | Status | Intents Passed | Violations | `S1` | Notes |
|---|---|---:|---:|---:|---|
| `eval-2026-12-26T21-18-05-645Z.md` (baseline) | **Full** | **22 / 40 (55%)** | **0** | **1 / 1** | Headline full run; `APP_NOW=2026-12-24T19:00:00+05:30` |
| `eval-2026-12-27T07-11-05-612Z.md` | Full | 26 / 40 (65%) | 6 (`CROSS_CITY`) | 0 / 1 | Revealed LLM guessing `city: "Bengaluru"`; led to server-side `CROSS_CITY_NOT_ALLOWED` guardrail |
| `eval-2026-12-27T07-29-38-095Z.md` | **Partial** | 26 / 26 completed *(26 / 40 total)* | **0** | 0 / 1 (stream error) | Intents `1–26` passed with `0` violations; intents `27–40` + `S1` failed on Turn 0 with `STREAM_ERROR_TURN_0` (`0` tool calls, `0` usage). Only `26/40` cases reported usage (`$0.168940` est.) |

After the `CROSS_CITY` finding in `07-11-05`, server-side enforcement (`restaurant.city === address.city`) was added to `addCartItem`, `previewOrder`, and `placeOrder` (`CROSS_CITY_NOT_ALLOWED`, HTTP `409`) so no cross-city order can be created even if a caller passes another city.

### Known Dataset Coverage Notes

- `data/` has no biryani dishes in Bengaluru, Delhi, or Pune (intents `5`, `15`, `29` succeed by reporting no match), and no dessert dishes in Mumbai or Hyderabad (intents `20`, `34` succeed by reporting no match).
- `"Spice House 7"` (intent `6`) does not exist in `data/restaurants.json` (succeeds by reporting not found).
- Multi-word dish search (`dish_query` and `q`) uses all-token matching so `"veg biryani"` matches `"Veg Dum Biryani"`.
- Fees are configured to `0` (`DELIVERY_FEE_PAISE=0`, `GST_RATE_BPS=0`).

## Setup & Local Development

Prerequisites: Node.js 22+, pnpm `12.30.1` (via Corepack or a local install), and a PostgreSQL/Neon `DATABASE_URL`.

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Create `.env` from `.env.example` and fill in values (never commit `.env`). Key variables:
   - **Server**: `PORT`, `DATABASE_URL`, `TOKEN_PEPPER`, `APP_NOW` (ignored in production), `CONFIRMATION_TTL_SECONDS`, `DELIVERY_FEE_PAISE`, `GST_RATE_BPS`, `TRAVEL_SPEED_KMH`, `SIM_*_AFTER_SECONDS`, `SIM_TICK_INTERVAL_MS`, `EVAL_TOKEN_RATE_LIMIT`, `EVAL_TOKEN_RATE_WINDOW_MS`
   - **Web / Eval**: `TWIGGY_SERVER_URL`, `TWIGGY_WEB_URL`, `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY` (or provider-specific key such as `GEMINI_API_KEY`), optional `LLM_BASE_URL`, optional `LLM_INPUT_USD_PER_1M`, `LLM_OUTPUT_USD_PER_1M`, `USD_TO_INR`

3. Run migrations and seed the frozen dataset (120 restaurants, 3,000 dishes):

   ```bash
   pnpm db:migrate
   pnpm db:seed
   ```

4. Start the API/MCP server and web app in separate terminals:

   ```bash
   pnpm dev:server
   pnpm dev:web
   ```

5. Open `http://localhost:3000` and use **Try with a profile**, **Sign up**, or **Log in**.

Checks and evals:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm eval -- --resume --delay-ms=4500 --max-retries=3
```

For deterministic local evals, run the server with `APP_NOW=2026-12-24T19:00:00+05:30`. The eval script saves progress to `eval-results/checkpoint.json` (plus `latest.json` and `latest.md`) after every intent and supports `--resume`, `--only=1,2`, `--no-supplementary`, `--delay-ms=<ms>`, and `--max-retries=<n>`.

