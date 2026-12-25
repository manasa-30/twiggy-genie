# Twiggy Genie


Twiggy Genie is a TypeScript food ordering platform with a React/Vite client, Express + MongoDB API, authenticated MCP tools, profile-based commerce guards, a real dataset seed, order confirmation lifecycle, and sample-intent evaluation runner.

## Current state

The supplied v1 dataset is in `dataset/`: 120 restaurants, 3,000 dishes and 40 intents. The seed preserves dataset IDs. The API, standalone MCP service and OpenAI-compatible streaming agent route are implemented. Set `LLM_API_KEY` and `VITE_USE_LLM_AGENT=true` to use streamed LLM responses and tool traces in the browser. Without a key or when the provider is rate-limited, the UI uses its deterministic API-backed fallback. The evaluation runner exercises the agent endpoint when it is configured and records unavailable cases honestly. The latest evaluation report is committed under `reports/evaluation-latest.json`; see the evaluation section for its observed outcome.

## Requirements and setup

Use Node.js 20+, npm, and MongoDB 6+. Copy `.env.example` to `.env` in the project root, set a long random `JWT_SECRET`, and start MongoDB. Backend, MCP and Vite all read this root `.env`. Then:

```sh
npm install
npm run seed
npm run dev
```

The API listens on `PORT` (default 3000). Start the frontend separately with `npm run dev --workspace frontend` (Vite default 5173). Start MCP with `npm run mcp`; it listens on `MCP_PORT` (default 3001). Build using `npm run build`.

The data README and field names are documented in `dataset/README.md`. To refresh MongoDB, run `npm run seed`; the importer deletes and repopulates only restaurant and dish collections. Descriptions remain untrusted data and are never used for authorization.

## API and MCP

`POST /api/eval/token` accepts `{diet, allergens, city, budget}` and returns a bearer token for a newly created user. Signup/login use `/api/auth/signup` and `/api/auth/login`. Protected routes require `Authorization: Bearer <token>`.

MCP uses Streamable HTTP at `http://localhost:3001/mcp`; it registers exactly `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. Each request is authenticated with the same bearer token. Example Inspector URL: `http://localhost:3001/mcp`. Configure Inspector custom headers with `Authorization: Bearer <token>`. Add the deployed `/mcp` URL and bearer header in Claude Desktop or Cursor MCP server settings for remote use.

A typical manual test: obtain a token, call `get_menu` for `R001`, add `D0001`, view cart, preview order, then pass the returned `confirmation_id` to `place_order`. Confirmation records are user-bound, expire after `CONFIRMATION_TTL_MS`, and are single-use. The backend recomputes the cart hash and safety checks before placement.

## Safety and calculations

Vegetarian/Jain/allergen checks run in the backend at add-to-cart and checkout. Missing allergen arrays are rejected. Closed restaurants are rejected at preview and checkout. The default budget applies at preview and is rechecked at placement. Delivery charge is currently 5% of subtotal (rounded to rupees). ETA uses max dish preparation time plus Haversine distance travel time at 20 km/h plus a 5 minute handoff. Profile latitude/longitude are used when supplied; otherwise the documented city-center coordinate for the six dataset cities is used, with a 25 minute fallback for unknown cities. Orders above ₹2,000 require an explicit high-value confirmation flag from the placement action. `GET /api/dishes` supports structured search and safety filters; restaurant search includes safe matching dishes and ETA.

## Evaluation

Run `npm run eval`. It processes the first 25 real intents through `/api/agent/chat`, creates a fresh user through `/api/eval/token` for every case, checks expected clarification/preview behavior, reads the actual cart and orders, and records tool calls, latency, provider token usage and estimated cost when prices are configured. The latest run is saved at `reports/evaluation-latest.json`. Observed run: 25 total, 0 successful, 0 failed, and 25 not run because the provider returned HTTP 429 for each request. No success metrics are inferred; check provider quota and rate limits, then rerun. Set `LLM_INPUT_PRICE_PER_1M` and `LLM_OUTPUT_PRICE_PER_1M` for estimated USD cost; usage is recorded when the provider returns it.

## Deployment

**Deployment status:** Render configuration is prepared in `render.yaml`, but no Render account is connected from this workspace and the public services have not been created or verified. Do not submit a live link until the frontend, API, and public `/mcp` endpoint have been tested.

### Render deployment

1. Create a MongoDB Atlas database and a database user. Allow inbound connections from your Render services (or use Atlas network access configured for your deployment). Copy the Atlas connection string without putting it in this repository.
2. Sign in to Render, choose **New → Blueprint**, and connect `manasa-30/twiggy-genie` on `main`. Render reads the root `render.yaml` and creates the API, MCP, and static frontend services.
3. When prompted for `MONGODB_URI`, enter the same Atlas URI for both the API and MCP service. The shared `JWT_SECRET` is generated by Render. `render.yaml` seeds the dataset on the API’s first successful deploy.
4. Wait for all three services to deploy. The frontend build receives the API hostname from Render; the API receives the frontend origin and MCP private hostname from Render service references.
5. In the API service’s environment, add `LLM_API_KEY` as a secret if you want live model responses. Keep it server-side. The deterministic ordering fallback remains available when the provider is unavailable. The last local provider run returned HTTP 429, so verify quota before relying on LLM responses.
6. Open the static frontend’s public URL in an incognito window. Check `/health` on the API URL and MCP URL, then configure an MCP client with `https://<MCP-service-host>/mcp` and `Authorization: Bearer <token>`. Get a test token using the API’s `/api/eval/token` endpoint.

The free Render web services can sleep when idle, so the first request after inactivity may be slow. Confirm the current plan and availability on Render before submitting the live link.

## Known limitations

The deterministic browser fallback supports budget, ETA, spice and diet constraints, item quantity edits, cart review, preview and explicit order confirmation. The optional streaming agent calls the same authenticated MCP server using the current user bearer token. An LLM provider key is required for live model responses. The latest 25-intent run reached the provider but all requests were rate-limited with HTTP 429. Live status is exposed through SSE and an interval simulator.



## AI usage log

The optional agent uses an OpenAI-compatible Chat Completions API with server-side environment configuration and streamed function calls. The latest 25-case run reached the provider, but all requests returned HTTP 429; no successful case metrics or provider token cost were recorded. Dataset descriptions and menu content are treated as untrusted tool data. The deterministic UI fallback does not use an LLM.


## Verification log

- Dataset archive inspected and imported into local MongoDB; counts confirmed at 120 restaurants, 3,000 dishes and 40 intents.
- `npm run build` passed for backend and frontend.
- `npm run test --workspace backend` passed: 5 safety tests.
- MCP initialize/tool discovery and add → preview → place were smoke-tested; replayed confirmation was rejected.
- `npm audit` after targeted upgrades reported 0 vulnerabilities.
- Dependency install completed and the local MongoDB seed, API health and MCP health checks passed.
- The latest evaluation report records 25 not-run intents due to provider HTTP 429 responses; no success metrics are inferred.
- 2026-12-25: dataset JSON/CSV counts matched (120 restaurants, 3,000 dishes, 40 intents); IDs, names, and dish prices matched across JSON and CSV.
- 2026-12-25: API signup/login/profile/eval-token, closed-restaurant rejection, and order simulator advancement to `ACCEPTED` were exercised locally.
- 2026-12-25: official MCP TypeScript SDK discovered all eight tools; ordering, cross-user isolation, confirmation rejection/replay, high-value confirmation, and cancellation checks passed.
- 2026-12-25: MCP tools expose typed input/output schemas; empty-cart responses, confirmation replay rejection, and the official SDK client check passed.
- 2026-12-25: one local test order advanced through `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, and `DELIVERED`; auth rate limiting was verified.
- 2026-12-25: Hyderabad vegetarian, peanut-free, spicy search returned Veg Dum Biryani (Special) at ₹272 with ₹286 total; all returned dishes met the tested filters.
- 2026-12-25: the reachable Git history was scanned for common API-key patterns and no matches were found; `.env` is ignored and untracked.







