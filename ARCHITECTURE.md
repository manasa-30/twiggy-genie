# Architecture

## System diagram

```mermaid
flowchart LR
  UI["React/Vite Genie Web App"] -->|REST + Bearer JWT| API["Express Commerce API"]
  UI -->|SSE chat stream| Agent["Streaming Agent Route"]
  UI -->|SSE order status| API
  Agent -->|MCP Streamable HTTP + Bearer JWT| MCP["Stateless MCP Server (/mcp)"]
  Ext["External MCP Client / Inspector"] -->|MCP Streamable HTTP + Bearer JWT| MCP
  API --> Guard["Commerce & Safety Guards"]
  MCP --> Guard
  Agent -->|Chat Completions SSE| LLM["OpenAI-Compatible LLM"]
  Guard --> DB[("MongoDB")]
  Seed["Auto-Seed / CLI Seeder"] --> DB
  Sim["Order Status Simulator"] --> DB
```

## Components

- **`frontend/`**: Responsive Vite/React application featuring profile/auth tabs (guest session, Sign In, Sign Up), session hydration on reload, natural-language chat with streaming deltas, compact MCP tool-call status chips, live cart with `+`/`−`/Remove quantity controls, synced preview/confirm flow, recent order history with live SSE tracking and cancel actions, and an explicit deterministic fallback when the LLM is unavailable.
- **`backend/src/index.ts`**: Express 5 Commerce API with `trust proxy`, security headers, CORS, rate limiting, JWT auth, catalog search, dish details (`GET /api/dishes/:id`), cart CRUD, atomic order placement, order history/cancel, SSE status stream, startup auto-seeding, and graceful shutdown.
- **`backend/src/mcp-server.ts`**: Stateless Streamable HTTP MCP server exposing the 8 exact tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) with typed Zod input/output schemas, CORS, per-request transport cleanup, bearer-token auth, `401` only for auth failures, and `405` JSON-RPC responses on `GET`/`DELETE /mcp`.
- **`backend/src/agent/route.ts`**: OpenAI-compatible streaming tool-calling loop with MCP URL normalization, request timeouts, client-disconnect abort handling, `stream_options` fallback, concise provider error logging, SSE `X-Accel-Buffering: no`, and live `preview`/`order` events synced to the UI.
- **`backend/src/safety/commerce.ts`**: Single source of truth for allergen normalization (`_` / `-` / spaces / trailing `s`), dietary enforcement (`veg`, `jain`, `eggetarian`, `nonveg`), fail-closed missing-allergen rejection, Haversine ETA calculation, cart validation, and atomic confirmation claiming (`placeConfirmedOrder`).
- **`backend/src/models/index.ts`**: Mongoose schemas and indexes (`User`, `Restaurant`, `Dish`, `Cart`, `Order`, `Confirmation`).
- **`backend/src/seed.ts`**: Idempotent dataset importer (`onlyIfEmpty` on API startup; full replace via CLI `npm run seed`) preserving original dataset string IDs.
- **`backend/src/eval.ts`**: End-to-end evaluator running the first 25 intents from `dataset/intents.json` and writing `reports/evaluation-latest.json`.

## Database design and indexes

- **`User`**: unique lowercase `email` (sparse for guest sessions), `passwordHash` (bcrypt cost 12), embedded `profile` (`diet`, `allergens[]`, `city`, `budget`, optional `address`, `lat`, `lng`).
- **`Restaurant`**: dataset string `_id` (`R001`–`R120`), compound index `{ city: 1, is_open: 1, available: 1 }`.
- **`Dish`**: dataset string `_id` (`D0001`–`D3000`), `restaurant_id`/`restaurantId`, `veg_type`, `jain_friendly`, `spice_level`, `allergens[]`, `price`, `prep_minutes`, compound indexes `{ restaurant_id: 1, available: 1, price: 1 }` and `{ restaurantId: 1, available: 1, price: 1 }`.
- **`Cart`**: unique `userId`, `items: [{ dishId, quantity }]` (one restaurant per cart enforced server-side).
- **`Order`**: `userId`, `restaurantId`, `restaurantName`, immutable line-item snapshots (`dishId`, `name`, `price`, `quantity`, `restaurantName`), `subtotal`, `charges` (5% rounded), `total`, `status`, `etaMinutes`; indexes `{ userId: 1, createdAt: -1 }` and `{ status: 1, updatedAt: 1 }`.
- **`Confirmation`**: unique UUID `id`, `userId`, `cartHash` (SHA-256), `total`, `used`, `expiresAt` with MongoDB TTL index (`expireAfterSeconds: 0`).

## Authentication flow

1. Users either create a quick session (`POST /api/eval/token`), sign up (`POST /api/auth/signup`), or sign in (`POST /api/auth/login`).
2. The API returns a 7-day JWT signed with `JWT_SECRET` (`sub` = Mongo `User._id`).
3. Both the REST API and MCP server require `Authorization: Bearer <token>`, verify the signature, and load the authoritative `User` record from MongoDB on every request.
4. No cross-user access is possible: carts, confirmations, and orders are always scoped to `user._id`.

## Tool execution flow

1. The frontend sends chat history and explicit confirmation flags to `POST /api/agent/chat`.
2. The agent streams completions from the configured OpenAI-compatible provider with the 8 MCP tool definitions.
3. For each requested tool call, the agent emits a `trace` event (`running`), forwards the user's Bearer JWT to `POST /mcp` over Streamable HTTP, and emits `complete` or `failed`.
4. Tool output is returned to the model as untrusted tool data; when `preview_order` succeeds, a `preview` event also updates the frontend confirmation button.
5. `place_order` is blocked both in the agent route (requires `explicitConfirmation === true`) and inside the shared `placeConfirmedOrder` guard (requires valid, unused, unexpired, owner-matched confirmation ID and matching SHA-256 cart hash).

## Cart and order flow

1. **Add / Update**: `assertSafeDish` checks availability, diet, and normalized allergens (failing closed if allergen data is missing or non-string). Restaurant open status, single-restaurant rule, quantity bounds (1–20), and profile budget cap are enforced with automatic rollback on failure.
2. **Preview**: Revalidates the entire cart and creates a single-use `Confirmation` document with SHA-256 cart hash, total, and expiry (`CONFIRMATION_TTL_MS`).
3. **Place**: `Confirmation.findOneAndUpdate({ id, userId, used: false, expiresAt: { $gt: now } }, { $set: { used: true } })` atomically claims the confirmation so concurrent duplicate submissions result in strictly one `201`/`PLACED` order and one `409` conflict. If pre-order validation fails (e.g., high-value >₹2,000 confirmation missing), the claim is rolled back so the user can retry after confirming.
4. **Live Tracking**: A background interval simulator advances orders through `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`; clients receive live updates via SSE (`GET /api/orders/:id/events` with `X-Accel-Buffering: no`). Orders in `PLACED` or `ACCEPTED` can be cancelled.

## Deployment architecture

`render.yaml` defines an acyclic 3-service deployment on Render connected to MongoDB Atlas:

1. `twiggy-genie-mcp` (Node web service, stateless `/mcp`, `/health`)
2. `twiggy-genie-api` (Node web service, references `twiggy-genie-mcp` URL, auto-seeds empty DB on boot, `/health`)
3. `twiggy-genie-web` (Static site built from `frontend/dist`, references `twiggy-genie-api` URL, SPA rewrite `/* → /index.html`)

A shared `JWT_SECRET` is generated in Render's `twiggy-genie-shared` environment variable group.

## Important trade-offs

- **Stateless MCP per request**: Creates a fresh `McpServer` + `StreamableHTTPServerTransport` per HTTP call and closes it on response close. Slightly higher per-call overhead than stateful sessions, but guarantees zero cross-user session leakage and works cleanly across restarts/replicas.
- **In-memory rate limiting & `pendingPreview` map**: Sufficient for a single-instance deployment; multi-replica deployments should move rate limits to Redis and rely on MongoDB confirmations rather than the in-memory `pendingPreview` hint.
- **Startup auto-seeding**: Eliminates the need for Render's paid `preDeployCommand` hook while keeping `npm run seed` available for explicit manual refreshes.
- **Free-tier hosting**: Render free web services sleep after 15 minutes of inactivity, trading instant cold starts for zero-cost persistence.
