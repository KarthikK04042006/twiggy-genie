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
3. `add_to_cart` — adds or sets dish quantity (`1..20`) by `dish_id` only; enforces diet, allergens, open hours, single-restaurant cart, and optional `max_total_rupees` hard cap.
4. `view_cart` — active cart items, pricing, cap status, `over_budget` warning, and `requires_extra_confirmation_if_placed`.
5. `preview_order` — revalidates cart and returns a single-use `confirmation_id` with TTL.
6. `place_order` — requires valid, unexpired, matching `confirmation_id` plus `over_budget_acknowledged: true` when over profile budget and `extra_confirmation: true` when total exceeds Rs 2,000.
7. `track_order` — advances the order simulator and returns current status and timeline.
8. `cancel_order` — cancels own order while `PLACED` or `ACCEPTED`.

## Evaluation Results

> **How this run was executed:** These evals ran **locally** against `http://localhost:3001` (`apps/server`) and `http://localhost:3000` (`apps/web`) with a **fixed evening IST clock** (`APP_NOW=2026-12-24T19:00:00+05:30`), using the Gemini provider configured via environment variables. The run was paused when the laptop restarted, then resumed from `eval-results/checkpoint.json` without rerunning completed intents (`eval-results/eval-2026-12-27T06-40-51-758Z.md`). They were **not** run against the live Render/Vercel URLs (where production ignores `APP_NOW` and overnight restaurants are closed).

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

### Known Dataset Coverage Notes

- `data/` has no biryani dishes in Bengaluru, Delhi, or Pune (intents `5`, `15`, `29` succeed by reporting no match), and no dessert dishes in Mumbai or Hyderabad (intents `20`, `34` succeed by reporting no match).
- `"Spice House 7"` (intent `6`) does not exist in `data/restaurants.json` (succeeds by reporting not found).
- Multi-word dish search (`dish_query` and `q`) uses all-token matching so `"veg biryani"` matches `"Veg Dum Biryani"`.
- Fees are configured to `0` (`DELIVERY_FEE_PAISE=0`, `GST_RATE_BPS=0`).

## Local Development

Copy `.env.example` to `.env` and fill in your values (never commit `.env`). Variable names only:

- **Server**: `PORT`, `DATABASE_URL`, `TOKEN_PEPPER`, `APP_NOW` (ignored in production), `CONFIRMATION_TTL_SECONDS`, `DELIVERY_FEE_PAISE`, `GST_RATE_BPS`, `TRAVEL_SPEED_KMH`, `SIM_*_AFTER_SECONDS`, `SIM_TICK_INTERVAL_MS`, `EVAL_TOKEN_RATE_LIMIT`, `EVAL_TOKEN_RATE_WINDOW_MS`
- **Web / Eval**: `TWIGGY_SERVER_URL`, `TWIGGY_WEB_URL`, `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY` (or provider-specific key), optional `LLM_BASE_URL`, optional `LLM_INPUT_USD_PER_1M`, `LLM_OUTPUT_USD_PER_1M`, `USD_TO_INR`

Common commands:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm dev:server
pnpm dev:web
pnpm eval -- --resume --delay-ms=4500 --max-retries=3
```

The eval script saves progress to `eval-results/checkpoint.json` (plus `latest.json` and `latest.md`) after every intent and supports `--resume`, `--only=1,2`, `--no-supplementary`, `--delay-ms=<ms>`, and `--max-retries=<n>`.

