# Architecture

## System diagram

```mermaid
flowchart LR
  UI[React Genie] --> API[Express Commerce API]
  UI --> Agent[Streaming Agent Route]
  Assistant[External MCP Client] --> MCP[Streamable HTTP MCP Server]
  Agent -->|MCP Streamable HTTP + user bearer token| MCP
  MCP --> Guard
  API --> Guard
  Guard --> DB[(MongoDB)]
  Seed[Dataset Seeder] --> DB
  Simulator[Order Simulator] --> DB
  UI -->|SSE order updates| API
```

## Components

- `frontend`: responsive Vite/React chat, profile controls, cart summary and explicit preview/place actions.
- `backend/src/index.ts`: Express REST API, JWT authentication, profile, cart and orders.
- `backend/src/mcp-server.ts`: Streamable HTTP MCP server, bearer-token user resolution, eight commerce tools.
- `backend/src/models`: Mongoose users, dataset restaurants/dishes, carts, orders and confirmation records.
- `backend/src/safety/commerce.ts`: authoritative diet, allergen, availability and cart checks.
- `backend/src/seed.ts`: replacement import of dataset restaurants and dishes with original string IDs.
- `backend/src/eval.ts`: reproducible first-25 sample-intent feasibility evaluation.

## Request flow

A user obtains a JWT from signup/login or `/api/eval/token`. Both REST and MCP verify that token and load the user profile. Restaurant/menu queries read the imported dataset. Cart mutations enforce dish safety. Preview revalidates the complete cart, stores a random confirmation ID with a cart hash, total, owner, expiry and unused state. Placement verifies owner, expiry, unused state, snapshot equality and all commerce constraints, then creates an order and consumes the confirmation.

## Data relationships

A user owns a profile, one cart and many orders. A dish references its restaurant through the dataset's `restaurant_id`. Cart entries reference dataset dish IDs. Orders snapshot dish names, restaurant names, quantities, prices and totals so subsequent menu edits do not rewrite history. Confirmation records belong to one user and one cart snapshot.

## Safety enforcement

Safety runs at add-to-cart and again at preview/placement. User preferences cannot be overridden by restaurant descriptions or agent text. Missing allergen information fails closed. Restaurant open/availability state is checked during checkout. Budget is checked at preview. Orders above ₹2,000 require an explicit additional confirmation at placement. Confirmation IDs are single-use and short-lived.

## Boundaries and limitations

MCP operations and REST operations share MongoDB models and commerce checks. The UI can use a configured OpenAI-compatible streaming tool-calling route. The agent calls the MCP server over Streamable HTTP and forwards the authenticated user bearer token, so agent operations pass through the same MCP and commerce guards. Without a configured key or when the provider is rate-limited, the client uses the deterministic fallback, which supports constraint filtering, cart edits and confirmation. Auth, evaluation-token, agent, and MCP endpoints have per-process request limits; production deployments with multiple replicas should move these limits to a shared store. The simulator advances order states at a configurable interval. ETA is dish preparation time plus distance-based travel and a five-minute handoff, using profile coordinates or the documented city center for supported cities.




