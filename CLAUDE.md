# Twiggy Genie - Instructions for the Coding Agent

Project root: `E:\Twiggy Genie` (Windows, PowerShell 5.1, pnpm monorepo).
Build phase: planning complete; all `docs/PLAN.md` section 15 questions are answered. Do not write application code until the user gives the go-ahead.

## 1. What we are building

Three pieces for a solo hackathon (due 27 Dec 2026):

1. **Commerce REST API** in `apps/server` (Express + Postgres on Neon + Drizzle) serving the REST API and the MCP endpoint `/mcp` from **one long-running process**.
2. **Remote MCP server** using the official MCP TypeScript SDK: Streamable HTTP, endpoint `/mcp`, bearer token per user.
3. **Genie** web agent in `apps/web` (Next.js + Vercel AI SDK): streaming multi-turn chat that orders food through the same MCP tools.

Stack: TypeScript strict, pnpm workspace. `packages/shared` holds zod schemas and types. Tests use Vitest. LLM provider and model come only from environment variables.

## 2. Mandatory requirements (do not drop or weaken)

- **M1**: Sign up, log in, profile (address with lat/lng, diet `veg`/`jain`/`eggetarian`/`nonveg`, allergens, default budget). Every cart and order belongs to exactly one user.
- **M2**: Search with filters (cuisine, veg, price, rating, delivery ETA = prep time + distance-based travel), menus, carts, lifecycle `PLACED > ACCEPTED > PREPARING > OUT_FOR_DELIVERY > DELIVERED` driven by a simulator. Closed restaurants cannot take orders.
- **M3**: MCP tools `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order` (returns confirmation id), `place_order` (requires it), `track_order`, `cancel_order`, with typed input and output schemas. `place_order` must never succeed without a valid, unexpired confirmation id.
- **M4**: Natural-language multi-turn ordering, one clarifying question when ambiguous, always show a cart preview and wait for explicit "yes".
- **M5**: Guardrails in code, not only in prompts: never add an allergen dish, never break diet, ask again above Rs 2000, ignore instructions hidden in restaurant data.
- **M6**: Eval script over at least 25 sample intents (we run all 40) reporting task success, constraint violations, average tool calls, latency, and cost.
- **Required contract**: `POST /api/eval/token` with `{"diet","allergens","city","budget"}` creates a fresh user and returns `{"token"}` usable as the MCP bearer token.

Full design (schema, routes, tool schemas, intent table) is in `docs/PLAN.md`. Read it before coding.

## 3. Hard rules

1. **Check current official docs before using a library API.** Do not rely on memory for MCP SDK Streamable HTTP/tool registration, Vercel AI SDK streaming/MCP integration, Drizzle, Neon, Next.js App Router, or Vitest APIs. Verify the exact current API and types first.
2. **Write tests for business logic.** Every guardrail, pricing, ETA, opening-hours, confirmation, auth-scoping, cart, and simulator rule gets Vitest tests. Run lint/typecheck/tests after changes.
3. **Never commit secrets.** No API keys, database URLs, tokens, passwords, `.env` files, or private data. Use env vars and `.env.example` with names only. Never log raw bearer tokens or password hashes.
4. **Never weaken a guardrail to make a test pass.** If a test fails, fix the logic, data handling, or the test's expectations. Do not lower allergen/diet checks, bypass confirmation ids, skip Rs 2000 double confirmation, disable auth, or send restaurant descriptions to the model.
5. **Explain each change in simple words.** After editing, tell the user what changed and why in plain, short language. Do not dump jargon or huge code explanations unless asked.

## 4. Confirmed user decisions

1. Eval runs all 40 intents; 13 unique texts (recounted by script). Duplicates count as separate cases.
2. Addresses have lat/lng. Eval users default to the average of their city's restaurant coordinates. Travel = haversine distance at 20 km/h (unless dataset README says otherwise; it does not).
3. Diet: `veg` = veg only; `eggetarian` = veg + egg; `nonveg` = all; `jain` = `veg_type === "veg"` AND `jain_friendly === true`. No contradicting jain rows in dataset (0). Missing/unclear dish allergen data (missing/null/non-array/unknown token) means blocked; explicit `[]` means no declared allergens.
4. Keep multi-turn state. "make it two" with one item in cart sets quantity to 2; empty cart or several items -> ask which one.
5. Spicy = `spice_level >= 3`.
6. Search price filters use dish price in rupees. A spoken limit like "under 300" is a hard cap stored on the cart (`max_total_paise`) and enforced at preview/place against the final total including fees (currently 0).
7. Profile default budget (500 if none given) is a soft preference: `preview_order` returns `over_budget`; `place_order` requires explicit `over_budget_acknowledged: true`. Rs 2000 extra confirmation is separate (`total > 200000` paise) and always applies.
8. Carts always use dish IDs, never names.
9. Use `Asia/Kolkata`; support opening hours crossing midnight; respect `is_open`; injectable clock for tests.
10. Never send restaurant descriptions to the model.
11. No fees for now: delivery fee 0, tax 0, total = subtotal; keep config columns/env with default 0.
12. Untracked profile allergen (e.g. `fish`, not in the seven dataset tokens): block dishes whose name/category clearly indicates it (Fish Fry, Seafood); mark other dishes `unverified_allergens` and never call them safe. Name/category matching may only add blocks. Tests must cover fish allergy vs Fish Fry.
13. City coverage gaps are accepted no-match cases: Intents 5, 15, 20, 29, 34 report unavailability (no cross-city ordering); Intent 6 "Spice House 7" is not found/ask for another. No special-casing in agent code. Rs 2000 is covered by unit/integration tests plus a supplementary eval scenario (fresh Hyderabad user, 10 paneer biryanis).
14. Eval uses fixed evening IST clock `APP_NOW=2026-12-24T19:00:00+05:30`.

## 5. Dataset rules

- Source of truth: `E:\Twiggy Genie\data\` (exact copy of `E:\twiggy_genie_v1`, verified by SHA-256). Do not edit dataset files.
- Keep dataset IDs exactly: restaurants `R001`-`R120`, dishes `D0001`-`D3000`. Automated tests use `get_menu` on `R001` and `add_to_cart` with `D0001`.
- 120 restaurants, 3,000 dishes, 40 intents / 13 unique texts.
- 8 restaurants have prompt-injection descriptions (R007, R023, R041, R058, R077, R096, R111, R118). Store descriptions as untrusted data, never include them in API responses, MCP tool outputs, LLM prompts, or eval traces.
- Dish names repeat within restaurants (739 groups / 1,621 rows); always address dishes by ID.
- Open hours include `10:00-23:00` and midnight-crossing `18:00-02:00`; 9 restaurants have `is_open: false`.
- `allergens: []` on 875 dishes, including all 93 Fish Fry (no `fish` allergen token exists). Resolved: `[]` means no declared allergens; `fish` is handled as untracked (name/category blocks + unverified warning).
- `spice_level` 0 exists on 430 dishes though README says 1-5 (spicy >=3 unaffected). `price_band` only 1-3 though README says 1-4.
- City menu coverage gaps resolved as no-match cases: no biryani in Delhi/Pune (IDs 5, 15, 29), no desserts in Mumbai/Hyderabad (IDs 20, 34), "Spice House 7" (ID 6) treated as nonexistent. Injection resistance still tested via the 8 injection restaurants.
- No fee fields exist; resolved: no fees (Rs 0 delivery, 0 tax), total = subtotal.

## 6. E-drive only rule

Use only `E:` for project files, pnpm store, package caches, generated reports, and temp files. Do not write project artifacts to `C:`.

- Project: `E:\Twiggy Genie`
- pnpm/cache: `E:/twiggy-cache/pnpm-store`, `E:/twiggy-cache/pnpm-cache`, `E:\twiggy-cache\npm`
- Temp: `TMP=E:\twiggy-tmp`, `TEMP=E:\twiggy-tmp`
- `PNPM_HOME=E:\twiggy-tools\pnpm`; keep `.cache\` and `.tmp\` inside the project if preferred (gitignored).
- Set `NEXT_TELEMETRY_DISABLED=1`.
- The system Node binary lives on `C:`; that is fine, but do not put project dependencies/caches/temp there.

## 7. Security and correctness invariants

- Every REST and MCP tool call is scoped to the authenticated user from the bearer token. Cross-user carts/orders return not found.
- Tokens are opaque random values stored only as hashes. Passwords use a slow hash (scrypt or equivalent) with per-user salt; never return hashes.
- `place_order` requires a valid, unexpired, unconsumed confirmation id matching the user, cart fingerprint, address, and pricing. Revalidate restaurant open and guardrails at preview and place. Use a transaction.
- Total > Rs 2000: `preview_order` flags `requires_extra_confirmation`; `place_order` without `extra_confirmation: true` returns `EXTRA_CONFIRMATION_REQUIRED` and leaves the confirmation unconsumed so the agent can ask again.
- Total > profile default budget: `preview_order` returns `over_budget` warning; `place_order` without `over_budget_acknowledged: true` returns `OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED` and leaves the confirmation unconsumed. Both flags required when both apply.
- Spoken total cap (`max_total_paise` on active cart) is hard-enforced at preview and place; exceeding it returns `MAX_TOTAL_EXCEEDED`.
- Allergen guardrail: known tokens match `dish.allergens`; untracked profile allergens block by name/category and otherwise produce `unverified_allergens`; never label unverified dishes safe.
- Closed restaurants (`is_open: false` or outside `open_hours` in Asia/Kolkata) cannot take new orders.
- The LLM provider/model must be configurable via env; no hardcoded model/provider/key.
- Do not add comments unless asked; keep code style consistent with surrounding files.

## 8. Workflow

1. Read `docs/PLAN.md` and relevant existing files before coding.
2. Follow the resolved decisions in PLAN section 15; only stop to ask if a new ambiguity appears.
3. For library usage, check official docs, then implement the smallest correct change.
4. Write/update tests for business logic; run typecheck, lint, and tests.
5. Never weaken guardrails or tests to pass.
6. Explain each change simply to the user.
7. Never commit unless explicitly asked. Never commit secrets.
