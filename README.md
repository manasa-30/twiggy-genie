# Twiggy Genie

Twiggy Genie is a full-stack TypeScript food ordering platform with a React/Vite web client, Express + MongoDB Commerce API, remote Streamable HTTP MCP server, authoritative dietary/allergen safety guards, optional OpenAI-compatible streaming agent, order status simulator, and reproducible 25-intent evaluation harness.

## Features

- **Real dataset**: 120 restaurants (111 open, 9 closed across Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune), 3,000 dishes, and 40 sample intents with original string IDs (`R001`–`R120`, `D0001`–`D3000`).
- **Commerce API**: Restaurant search & filtering, menu retrieval, dish details (`GET /api/dishes/:id`), cart add/update/remove/validation, order preview & placement, order history, cancellation, and live SSE order updates.
- **MCP Server**: Stateless Streamable HTTP server at `/mcp` with CORS, bearer-token user isolation, typed Zod schemas, and the 8 commerce tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.
- **Genie Web App**: Natural-language chat with streaming responses, compact MCP tool-call chips, live cart panel with `+`/`−`/Remove controls, explicit preview/confirmation flow, guest profile or email/password Sign In & Sign Up, persistent profile/cart/order hydration, and live order tracking with cancellation.
- **Safety & Reliability**: Authoritative veg/Jain/eggetarian/allergen checks (including underscore/hyphen normalization such as `tree_nut` vs `"tree nuts"`), fail-closed handling for missing allergen arrays, closed-restaurant blocking, single-restaurant carts, budget caps, atomic confirmation claiming (prevents duplicate concurrent orders), high-value confirmation (>₹2,000), and prompt-injection defense.
- **Honest AI Fallback**: Uses `LLM_API_KEY` for live OpenAI-compatible streaming responses over MCP. When the provider is missing, rate-limited (HTTP 429), or unreachable, Genie clearly notifies the user and runs its deterministic API-backed fallback without fabricating AI responses.

## Feature status

| Component | Status | Notes |
|---|---|---|
| Dataset & Seeding | Complete | Auto-seeds on startup if DB is empty; `npm run seed` refreshes |
| Commerce API | Complete | Verified end-to-end against MongoDB 8.3 |
| Streamable HTTP MCP Server | Complete | All 8 tools, CORS, 401/405 handling, cross-user isolation verified |
| Genie Frontend | Complete | Auth tabs, live cart `+/-`, tool traces, order history, SSE tracking |
| Unit & E2E Tests | Complete | 13/13 unit tests passed; 9/9 live E2E checks passed |
| 25-Intent LLM Evaluation | Blocked by provider quota | Latest saved run: 0 passed, 0 failed, 25 not_run (HTTP 429) |
| Cloud Deployment | **Live & Verified** | 7/7 live production checks passed across Web, API, MCP & Atlas |

## Architecture overview

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full Mermaid diagram, data model, indexes, auth flow, tool execution flow, and deployment DAG.

## Technologies used

- **Backend & MCP**: Node.js 20+, TypeScript, Express 5, Mongoose 9, MongoDB, Zod 4, `@modelcontextprotocol/sdk`, `jsonwebtoken`, `bcryptjs`, `cors`, `dotenv`
- **Frontend**: React 19, Vite 6, TypeScript
- **Testing & Tooling**: Node test runner (`node:test`), `tsx`, Render Blueprint (`render.yaml`)

## Prerequisites

- Node.js 20+ and npm
- MongoDB 6+ (local or MongoDB Atlas)
- Optional: An OpenAI-compatible API key with active quota for live LLM responses

## Local installation

```sh
git clone https://github.com/manasa-30/twiggy-genie.git
cd twiggy-genie
npm install
cp .env.example .env
```

Edit `.env` in the repository root and set a strong random `JWT_SECRET` (at least 32 characters). Leave `LLM_API_KEY` empty to test the deterministic fallback, or supply an active OpenAI-compatible key.

## Environment configuration

All services (`backend`, `mcp-server`, `frontend`) read the root `.env` file. Key variables:

- `MONGODB_URI`: MongoDB connection string (local or Atlas)
- `JWT_SECRET`: Secret used to sign and verify Bearer JWTs
- `PORT` / `MCP_PORT`: Ports for Commerce API (`3000`) and MCP server (`3001`)
- `FRONTEND_URL`: Allowed CORS origin(s), comma-separated
- `MCP_SERVER_URL`: Full remote MCP endpoint (`http://localhost:3001/mcp` locally)
- `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`: OpenAI-compatible LLM configuration
- `LLM_INPUT_PRICE_PER_1M`, `LLM_OUTPUT_PRICE_PER_1M`: Optional USD rates for eval cost estimates
- `SIMULATOR_INTERVAL_MS`: Order status advancement interval (default `15000` ms)
- `CONFIRMATION_TTL_MS`: Preview confirmation lifetime (default `300000` ms)
- `VITE_API_URL`, `VITE_USE_LLM_AGENT`: Frontend API URL and LLM mode toggle

Never commit `.env` or real credentials. `.env.example` contains placeholders only.

## Dataset setup and seeding

The dataset is stored in `dataset/` (`restaurants.json`, `dishes.json`, `intents.json`, plus CSV equivalents).

- On API startup, if MongoDB has 0 restaurants or 0 dishes, the API **auto-seeds** idempotently.
- To manually refresh the restaurant and dish collections (preserving IDs `R001`–`R120` and `D0001`–`D3000`):

```sh
npm run seed
```

## Running locally

Start MongoDB, then run each service in its own terminal:

1. **Commerce API** (port `3000`):
   ```sh
   npm run dev
   ```
2. **MCP Server** (port `3001`, endpoint `/mcp`):
   ```sh
   npm run mcp
   ```
3. **Genie Frontend** (port `5173`):
   ```sh
   npm run dev --workspace frontend
   ```

Build all workspaces for production:

```sh
npm run build
```

## Test logins

No hardcoded credentials are required. In the app sidebar you can:
- Use the default **Profile** tab to create a quick session via `POST /api/eval/token`, or
- Switch to **Sign up** / **Sign in** to create and reuse a password-protected account via `/api/auth/signup` and `/api/auth/login`.

## API & MCP quick reference

- Health: `GET /health` (returns HTTP `200` when MongoDB is connected, `503` otherwise)
- Auth: `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/eval/token`, `GET/PUT /api/profile`
- Catalog: `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET /api/dishes`, `GET /api/dishes/:id`
- Cart: `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:id`, `DELETE /api/cart/items/:id`
- Orders: `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`, `GET /api/orders/:id/events` (SSE)
- Agent: `POST /api/agent/chat` (SSE streaming, forwards Bearer token to MCP)
- MCP (`POST /mcp`, Streamable HTTP): `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`

## Tests and evaluation

```sh
# Unit & safety tests (13 tests)
npm run test --workspace backend

# 25-intent end-to-end LLM evaluation (requires running API, MCP, DB, and funded LLM_API_KEY)
npm run eval
```

Latest verified results (2026-12-26):
- `npm run build`: **Passed** (backend `tsc` + frontend `vite build`)
- `npm run test --workspace backend`: **13 passed, 0 failed**
- End-to-end local verification (MongoDB 8.3 + compiled API + compiled MCP): **9 passed, 0 failed** — covered auto-seeding (120 restaurants, 3,000 dishes), health checks, signup/duplicate 409/login/profile, restaurant search, menu & dish details, closed-restaurant blocking, `tree_nut` vs `"tree nuts"` blocking, spicy veg ≤₹300 Bengaluru search, cart CRUD, concurrent duplicate-order race prevention (`[201, 409]`), high-value (>₹2,000) double confirmation, cross-user isolation, invalid ObjectId `404`, MCP CORS/405/401/8 tools/full workflow/race prevention, and order status simulator advancement.
- **Live Render production verification: 7 passed, 0 failed** — verified Web HTML & bundled `VITE_API_URL`, API `/health` (Atlas connected), MCP `/health` (Atlas connected), API CORS for exact Web origin, live auth/search (`"Mysore Masala Dosa (Regular)"` ₹272, ETA 25 min)/dish details, live MCP CORS/`405`/`401`/all 8 tools/full order workflow/replay block/cross-user isolation/cancel, and `/api/agent/chat` connectivity.
- 25-intent LLM evaluation ([reports/evaluation-latest.json](./reports/evaluation-latest.json)): **0 passed, 0 failed, 25 not_run** (provider returned HTTP `429 credit_balance_exhausted`). Add billing credits or switch to an active OpenAI-compatible key (`LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`), then rerun `npm run eval`.

## Deployment (Render + MongoDB Atlas)

**Current status:** **Live and verified** on Render + MongoDB Atlas (acyclic DAG: `twiggy-genie-mcp` ← `twiggy-genie-api` ← `twiggy-genie-web`), with auto-seeding on startup and SPA rewrite rules.

### Step-by-step deployment

1. **Create MongoDB Atlas database** (free M0 cluster), add a database user, allow access from Render (`0.0.0.0/0` or Render outbound IPs), and copy the `mongodb+srv://...` URI (never commit it).
2. **Create Render Blueprint**: Go to Render → **New → Blueprint**, select `manasa-30/twiggy-genie` on branch `main`. Render reads `render.yaml` and creates:
   - `twiggy-genie-mcp` (Node web service, `/mcp`, `/health`)
   - `twiggy-genie-api` (Node web service, auto-seeds empty Atlas DB on boot, `/health`)
   - `twiggy-genie-web` (Static site, built from `frontend/dist`)
3. **Enter secret environment variables** when prompted:
   - `MONGODB_URI` (same Atlas URI for both `twiggy-genie-mcp` and `twiggy-genie-api`)
   - `LLM_API_KEY` (on `twiggy-genie-api`, optional if using fallback; verify active quota)
   - `FRONTEND_URL` (on `twiggy-genie-api`: after `twiggy-genie-web` is created, paste its exact `https://...onrender.com` URL and redeploy API)
   - `JWT_SECRET` is auto-generated and shared via Render's `twiggy-genie-shared` group.
4. **Verify live URLs** in an incognito window:
   - `https://<api-url>/health` → `{"ok":true,"service":"twiggy-genie-api","db":"connected"}`
   - `https://<mcp-url>/health` → `{"ok":true,"service":"twiggy-genie-mcp","db":"connected"}`
   - `https://<web-url>` → run a full search → cart → preview → confirm → track flow.

*Verified Live URLs:*
- Live App (Frontend): https://twiggy-genie-web-pjck.onrender.com
- Commerce API: https://twiggy-genie-api-lhai.onrender.com
- MCP Server: https://twiggy-genie-mcp-drk5.onrender.com/mcp

*Note:* Render free web services sleep after 15 minutes of inactivity; the first request after sleep takes ~30–60 seconds.

## AI usage log

- **Optional runtime agent**: OpenAI-compatible Chat Completions API with SSE streaming and function calling routed through the authenticated MCP server (`backend/src/agent/route.ts`). Restaurant and dish descriptions are treated strictly as untrusted data.
- **Last 25-intent eval run**: Reached the configured OpenAI endpoint, returned HTTP `429` on all 25 requests (0 tokens/cost recorded).
- **Deterministic fallback**: Does not invoke an LLM; executes real API queries and safety checks directly.
- **Security**: Reachable Git history (14 commits) was scanned with no real API keys, passwords, JWTs, or credentialed URIs found. `.env` is ignored and untracked.
