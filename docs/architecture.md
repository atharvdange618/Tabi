# System Architecture

> Last updated: 2026-12-13. Tabi is a collaborative trip planning platform built with the MERN stack.

---

## High-Level Overview

```mermaid
graph LR
    subgraph Client
        A[Next.js 16<br/>App Router]
    end

    subgraph Agents
        M[MCP clients<br/>Codex, OpenCode]
    end

    subgraph External
        B[Clerk]
        C[Cloudinary]
    end

    subgraph Server
        D[Express API<br/>Node.js runtime]
        N[MCP route<br/>/mcp]
    end

    subgraph Database
        E[MongoDB Atlas]
    end

    A -- "REST + Bearer JWT" --> D
    A -- "Auth UI + Session" --> B
    M -- "Streamable HTTP<br/>Clerk OAuth token" --> N
    N --> D
    B -- "Webhook<br/>user.created / user.updated" --> D
    D -- "Mongoose" --> E
    D -- "SDK upload/delete" --> C
    A -- "Cloudinary URLs<br/>read-only" --> C
```

**Three deployable units:**

1. **Client** (Next.js on Hostinger KVM2) handles rendering, routing, and client-side state.
2. **Server** (Express on Hostinger KVM2 with Node.js runtime) handles business logic, data access, file uploads, and the MCP endpoint.
3. **Database** (MongoDB Atlas M0) stores all application data.

Three external services are integrated:

- **Clerk** owns authentication entirely. The client uses Clerk's UI components and session management. The server verifies JWTs and MCP OAuth tokens.
- **Cloudinary** handles media storage. Files go client → server → Cloudinary, never client → Cloudinary directly.
- **Resend** sends invite email. Without `RESEND_API_KEY`, the server logs the email instead of sending it.

MCP clients are not a deployable unit. They connect to the server and act as the signed-in traveler. Every write goes through a proposal that the traveler approves in the Tabi UI.

---

## Technology Choices and Trade-offs

### Why Next.js 16 App Router (not Pages Router, not plain React)

| Factor        | App Router                            | Pages Router / CRA               |
| ------------- | ------------------------------------- | -------------------------------- |
| SEO           | Built-in Metadata API, per-page OG    | Manual `<Head>` management       |
| Data fetching | Server Components + RSC               | `getServerSideProps` boilerplate |
| Route groups  | `(auth)` grouping without URL nesting | Not possible                     |
| Streaming     | Native with `loading.tsx`             | Not supported                    |

The App Router is the right choice here because trip detail pages benefit from server-side metadata generation (for OG sharing links) and the route group pattern cleanly separates auth pages from the main app.

**Trade-off accepted:** App Router has a steeper learning curve and some libraries (Recharts, react-day-picker) need `'use client'` wrappers since they rely on browser APIs.

### Why Express (not Next.js API Routes)

Keeping the API separate from the Next.js app is a deliberate choice:

1. **Independent scaling.** Both the API and frontend are deployed on Hostinger KVM2, keeping everything on one server and simplifying infrastructure management.
2. **Middleware control.** Express middleware ordering (Helmet → HPP → CORS → JSON → Auth → Route) is explicit and testable. Next.js API routes don't give this level of control.
3. **Testability.** Supertest can bind directly to the Express `app` object without starting a server, making integration tests fast and deterministic.

**Trade-off accepted:** Two separately deployed services means CORS configuration and managing two deployment pipelines. But for this project size, the operational overhead is minimal.

### Why MongoDB (not PostgreSQL)

The MERN stack constraint mandates MongoDB. But even without the constraint:

- Trip data is inherently hierarchical (trip → days → activities), and MongoDB's document model maps well to this.
- The schema is well-defined enough for Mongoose to enforce structure, which solves MongoDB's usual "schemaless chaos" problem.
- MongoDB Atlas M0 is free, which matters for a hackathon.

**Trade-off accepted:** No foreign key constraints. Referential integrity is enforced in application code (Mongoose refs + service-layer cascade deletes). This is acceptable because all writes go through a single API server, so there's no risk of concurrent processes bypassing the integrity checks.

### Why Clerk (not custom auth)

- Zero auth backend code. No password hashing, no session tables, no refresh token rotation.
- Pre-built UI components (`<SignIn />`, `<SignUp />`) that can be themed.
- Webhook-based user sync is a one-time setup.

**Trade-off accepted:** Vendor lock-in on authentication. If Clerk's free tier (10k MAU) is exceeded, there's a cost. But for a hackathon project, this is a non-concern.

### Why MCP (not a bespoke CLI or API keys)

Trip planning is a good fit for an agent: it needs web research, cost estimates, and several writes that depend on each other. MCP gives any compatible client the same tool surface without Tabi shipping a client-specific integration.

The constraint was trust. An agent token must not be able to change a trip on its own. The design splits read from write:

- Read tools run with the traveler's OAuth identity.
- Write tools create a `TripChangeProposal`, return an approval URL, and do nothing until the traveler approves on a signed-in page.
- Applying re-reads the data the preview depended on. If the trip, its cost estimate, or a confirmed reservation changed, the apply fails and asks for a new proposal.

**Trade-off accepted:** The flow takes two calls and one browser step. That friction is the point. Clerk OAuth machinery and the proposal state machine are more code than a shared API key, but an API key would let any agent edit a trip silently.

---

## Request Lifecycle

Every authenticated API request follows this exact path:

```mermaid
sequenceDiagram
    participant C as Client
    participant CL as Clerk
    participant E as Express
    participant MW as Middleware Stack
    participant S as Service
    participant DB as MongoDB

    C->>CL: getToken()
    CL-->>C: JWT
    C->>E: GET /api/v1/trips/:id/days<br/>Authorization: Bearer JWT

    E->>MW: 1. httpLogger
    MW->>MW: 2. helmet()
    MW->>MW: 3. hpp()
    MW->>MW: 4. cors()
    MW->>MW: 5. clerkAuth (clerkMiddleware)
    Note over MW: Verifies the Clerk session and attaches auth state
    MW->>MW: 6. express.json()
    MW->>MW: 7. requireAuthentication
    Note over MW: 401 when there is no active session
    MW->>MW: 8. resolveDbUser
    Note over MW: Looks up users by clerkId, attaches req.dbUserId
    MW->>MW: 9. requireMembership
    Note over MW: Checks tripmembers, returns 403 when the user is not a member

    MW->>S: Controller calls Service
    S->>DB: Mongoose query
    DB-->>S: Documents
    S-->>E: Formatted response
    E-->>C: JSON response
```

### Middleware Stack

| Order | Middleware | Scope | Purpose |
| --- | --- | --- | --- |
| 1 | `httpLogger` | Global | Pino request logs with method, path, status, duration |
| 2 | `helmet()` | Global | Security headers (CSP, HSTS, X-Frame-Options, etc.) |
| 3 | `hpp()` | Global | Prevents HTTP parameter pollution |
| 4 | `cors()` | Global | Restricts origins to `CLIENT_URL` |
| 5 | `clerkAuth` (`clerkMiddleware()`) | Global | Verifies the Clerk session on every request |
| 6 | `express.json()` | Global | Parses JSON, 10 MB limit. The Clerk webhook route is mounted before this with `express.raw()` |
| 7 | `requireAuthentication` | Route | 401 when there is no active session |
| 8 | `resolveDbUser` | Route | Maps `clerkId` → internal `userId` on `req.dbUserId` |
| 9 | `requireMembership` | Route | Checks `tripmembers` for access. Returns 403 if not a member |
| 10 | `requireRole(roles)` | Route | Restricts to specific roles (owner, editor) |
| 11 | `validate(schema)` | Route | Zod validation on `req.body` |

The health route and the MCP router are mounted before `clerkAuth`. `/mcp` authenticates itself with a Clerk OAuth token and audience check; it does not use session auth. The webhook route is mounted before `express.json()` because Svix verifies the raw body.

Middleware 1-6 runs on every request. Middleware 7-11 is applied per route as needed.

---

## Server Architecture

### Layered Design

```
routes/        → HTTP layer. Wires middleware + calls controllers.
controllers/   → Request/response handling. Validates, calls service, formats response.
services/      → Business logic. All DB operations, validations, orchestration.
models/        → Mongoose schemas and model definitions.
middleware/    → Auth, permissions, validation, error handling.
mcp/           → MCP router and tool registration. Calls the same services as REST.
lib/           → Utility modules (db connection, Cloudinary, logger, env, errors).
```

**Rules:**

- Routes never touch the database directly.
- Controllers never import Mongoose models directly.
- Services are the only layer that interacts with models.
- A service function can call other service functions (e.g., `deleteTripCascade` calls `deleteTripCascadeInSession`, then `destroyTripCloudinaryAssets`).
- MCP tools call services, not controllers. They do not duplicate business logic.

### Error Handling Strategy

All errors flow through a centralized error handler middleware at the bottom of the middleware stack:

```
Controller catches service errors
  → If known error (validation, not found, forbidden): returns structured JSON with status code
  → If unknown error: passes to Express error handler → returns 500 with generic message

Service throws typed errors:
  → NotFoundError (404)
  → ForbiddenError (403)
  → ValidationError (400)
  → ConflictError (409, e.g., duplicate invite)
  → UnauthorizedError (401)
  → LimitExceededError (422)
```

### Transactions

Writes that touch several collections run in a Mongo transaction: trip creation, date reconciliation, the delete cascade, ownership transfer, and applying an MCP proposal. The dev Mongo is a single-node replica set for this reason; a standalone `mongod` rejects sessions.

Every operation inside a transaction shares one session and runs sequentially. `Promise.all` on one session looks tempting and fails at runtime, so the cascade helpers await each write in order.

### MCP Request Path

MCP requests do not pass through `requireAuthentication` or `requireMembership`. `createMcpRouter` handles them:

1. Rejects a request whose `Origin` does not match the MCP resource.
2. Authenticates the bearer token with `clerkClient.authenticateRequest`, accepting only `oauth_token`, with the MCP URL as audience and no clock skew.
3. Checks the token issuer or opaque-token prefix against the Clerk instance that issued the keys.
4. Requires the `profile` scope.
5. Serves `POST /mcp` only, with a fresh `McpServer` and a streamable HTTP transport per request.

The route is mounted whenever `MCP_ENABLED === "true"`. `MCP_RESOURCE_URL` is then required, must be a canonical `.../mcp` URL (HTTPS, or HTTP on loopback), and the publishable and secret keys must come from one Clerk instance. The issuer is decoded from the publishable key, so the same code serves development and production without a branch.

### File Upload Flow

```mermaid
sequenceDiagram
    participant C as Client
    participant E as Express
    participant CL as Cloudinary
    participant DB as MongoDB

    C->>E: POST /api/v1/trips/:id/files<br/>multipart/form-data
    Note over E: Auth + membership check
    E->>E: Validate MIME type server-side
    E->>CL: cloudinary.uploader.upload(buffer)
    CL-->>E: { public_id, secure_url, bytes }
    E->>DB: Create file document with metadata
    DB-->>E: Saved document
    E-->>C: { data: fileDoc }
```

The client never gets Cloudinary credentials. All uploads are proxied through the server.

---

## Client Architecture

### Data Flow

```mermaid
graph TD
    A[Server Components] -->|fetch on server| B[REST API]
    C[Client Components] -->|TanStack Query| B
    C -->|UI-only state| D[Zustand Stores]
    C -->|Form state| E[React Hook Form]

    B -->|JSON| F[Axios Instance]
    F -->|auto-attach JWT| G[Clerk Session]
```

**Server data** (trips, activities, members, expenses) lives entirely in TanStack Query.
**UI state** lives in Zustand: `tripStore` holds the active day and tabs, `notificationStore` holds the unread count.
**Form state** (create trip, add activity) lives in React Hook Form, validated by Zod.

These three state domains never overlap. This is enforced by convention, not by tooling.

### Component Organization

```
components/
├── ui/              # shadcn base components (Button, Card, Input, etc.)
├── shared/          # App-wide reusable (Header, Sidebar, EmptyState, etc.)
├── trips/
│   ├── tabs/        # OverviewTab, PollsTab, and other trip tabs
│   └── ...          # Trip list, trip card, create trip form
├── itinerary/       # Day card, activity card, drag-and-drop, MapView, EmojiReactionPicker
├── members/         # Member list, invite form, role badge
├── budget/          # Expense table, budget chart, summary card
```

Each feature folder contains components specific to that feature. Components in `shared/` are feature-agnostic.

### Query Invalidation Strategy

TanStack Query uses a centralized key factory (`lib/queryKeys.ts`) that enables targeted invalidation:

| Mutation             | Invalidates                     | Why                              |
| -------------------- | ------------------------------- | -------------------------------- |
| Create/update trip   | `queryKeys.trips()`             | Dashboard list needs refresh     |
| Add/reorder activity | `queryKeys.tripDays(tripId)`    | Day view shows activities inline |
| Add/delete expense   | `queryKeys.tripBudget(tripId)`  | Budget summary recalculates      |
| Invite/remove member | `queryKeys.tripMembers(tripId)` | Member list updates              |

Optimistic updates are used for **reordering activities** and **toggling checklist items** because these are frequent, low-risk operations where instant feedback matters more than consistency guarantees.

---

## Security Model

### Authentication Flow

```
1. User signs in via Clerk UI components (client-side)
2. Clerk manages the session JWT (automatic rotation, no refresh tokens)
3. On every API call, Axios interceptor calls Clerk.session.getToken()
4. Server verifies JWT via @clerk/express middleware
5. resolveDbUser middleware maps clerkId → internal user ObjectId
```

There is no custom token table, no refresh token logic, no session storage on the server. Clerk handles all of this.

### Authorization Model

Two layers:

1. **Membership check** (`requireMembership`): "Is this user a member of this trip?" Returns **403** when the user is authenticated but not a member.
2. **Role check** (`requireRole`): "Does this member have the right role?" Applied on routes that require specific permissions (e.g., only owners can delete trips).

The permissions matrix from the PRD is enforced at the middleware level, not just hidden in the UI. This means even if someone crafts a direct API call, they can't bypass role restrictions.

A 404 is reserved for a resource that is genuinely missing, including a URL param that fails MongoDB's ObjectId cast. The `requireMembership` middleware catches `CastError` and returns 404.

### Input Validation

All user input is validated twice:

1. **Client-side** via React Hook Form + Zod (for immediate feedback).
2. **Server-side** via Zod middleware (for security, because client validation can be bypassed).

Both layers use the same Zod schemas from `shared/validations/`.

---

## Deployment Architecture

Deployment detail (deployable units, vhost routing, scaling limits, reliability mechanics, pipeline) lives in [`system-design.md`](system-design.md). This section keeps the summary.

```mermaid
graph LR
    subgraph Hostinger KVM2
        A[Next.js Client]
        B[Express API<br/>Node.js runtime]
    end

    subgraph MongoDB Atlas
        C[M0 Free Cluster]
    end

    subgraph Clerk Cloud
        D[Auth Service]
    end

    subgraph Cloudinary
        E[Media CDN]
    end

    A -->|REST calls| B
    B -->|Mongoose| C
    D -->|Webhook| B
    B -->|SDK| E
    A -->|Session| D
```

| Service  | Platform       | Why this platform                                |
| -------- | -------------- | ------------------------------------------------ |
| Client   | Hostinger KVM2 | Next.js frontend, co-located with API server     |
| Server   | Hostinger KVM2 | PM2-managed Node.js process, low cost            |
| Proxy    | nginx          | TLS, HTTP/2, one domain for the client and `/api` |
| Database | MongoDB Atlas  | Free M0 cluster, managed backups, Atlas UI       |
| Auth     | Clerk          | Managed auth with generous free tier (10k MAU)   |
| Media    | Cloudinary     | Free tier (25GB), built-in image transformations |
| Email    | Resend         | Invite email; optional in local development      |

The client rewrites `/api/:path*` to the Express server through `API_URL`. nginx terminates TLS and routes the public hostname. PM2 runs `dist/server/index.js` with `--env-file-if-exists=.env` from `server/`, restarts on memory pressure, and writes rotated logs under `logs/`. `compose.yaml` is the local stack only: it builds both apps and runs Mongo as a replica set, with file sync into the containers.

MCP is enabled per environment with `MCP_ENABLED` and a canonical `MCP_RESOURCE_URL`, and that exact URL has to be registered as an MCP server in Clerk. nginx routes `/mcp` and `/.well-known/oauth-protected-resource/` straight to the Express port, because the Next rewrite only covers `/api`.

### Environment Variable Separation

Each deployment target has its own set of environment variables. The server and client never share secrets:

- **Client** only has `NEXT_PUBLIC_*` variables (publishable Clerk key, API URL).
- **Server** has all secrets (Clerk secret key, MongoDB URI, Cloudinary credentials).
- **Clerk secret key** appears in both the client (for server-side Next.js operations) and the server, but the client's copy is a `CLERK_SECRET_KEY` that is NOT prefixed with `NEXT_PUBLIC_` and is therefore never exposed to the browser.

---

## Testing Strategy

Both packages use Vitest. The server suite is 21 files and 409 tests; the client suite is 8 files and 29 tests (both run 2026-12-13).

### Server Testing

| Layer | Tool | What it tests |
| --- | --- | --- |
| Integration | Vitest + Supertest | Full request lifecycle (middleware → DB) |
| MCP | Vitest + Supertest | OAuth challenges, tool calls, approval and apply paths |
| Database | mongodb-memory-server | In-memory MongoDB per suite |

The setup file (`src/test/setup.ts`) starts mongodb-memory-server, connects Mongoose, clears collections between tests, and tears down after the suite. Tests import the Express `app` directly from `src/app.ts` without `app.listen()`, so there are no port conflicts. `fileParallelism` is off because the suites share one in-memory database.

On Windows the suite needs `MONGOMS_VERSION=8.2.6` and `--hookTimeout=60000`. The default 10-second hook kills the app import even when the binary is already cached.

### Client Testing

The client uses Vitest in a Node environment. Tests render components to static markup or exercise pure helpers: proposal review page, trip layout, SEO, sitemap, proxy route matcher, checklist hook, map offsets, research panel.

Playwright is not set up. End-to-end flows are still manual, and the MCP pilots run against real clients.

---

## Notification System Architecture

The notification system uses an **event-driven architecture** to decouple notification creation from business logic operations.

### Event Flow

```mermaid
sequenceDiagram
    participant Service as Business Service
    participant Emitter as NotificationEmitter
    participant NotifService as NotificationService
    participant DB as MongoDB
    participant Client as Frontend

    Service->>+Emitter: emit('ownership.transferred', payload)
    Emitter->>+NotifService: trigger event listeners
    NotifService->>+DB: bulk create notifications
    DB-->>-NotifService: success
    NotifService-->>-Emitter: complete
    Emitter-->>-Service: event handled

    Note over Client: Polling every 10 seconds
    Client->>+DB: GET /api/v1/notifications
    DB-->>-Client: return notifications + unread count
    Client->>Client: show toast + update bell badge
```

### Components

1. **NotificationEmitter** (`server/src/lib/notificationEmitter.ts`)
   - Type-safe EventEmitter singleton
   - Defines event constants and payload interfaces
   - Events: `ownership.transferred`, `member.left`, `comment.created`, etc.

2. **NotificationService** (`server/src/services/notification.service.ts`)
   - Registers listeners for all notification events
   - Creates notification records for relevant users
   - Provides CRUD operations for notifications

3. **Frontend System**
   - **NotificationCenter**: Bell icon with unread badge + side sheet
   - **NotificationStore**: Zustand store for real-time unread count
   - **Auto-polling**: TanStack Query refetches every 10 seconds
   - **Toast notifications**: Shows new notifications regardless of page

### Event Types & Recipients

| Event Type              | Triggered By              | Recipients                              |
| ----------------------- | ------------------------- | --------------------------------------- |
| `ownership_transferred` | acceptOwnershipTransfer() | Old owner, new owner, all other members |
| `member_left`           | leaveTripSelf()           | All remaining trip members              |
| `member_invited`        | inviteMember()            | All existing trip members               |
| `comment_created`       | createComment()           | All trip members (configurable)         |
| `expense_added`         | createExpense()           | All trip members except expense creator |
| `role_changed`          | updateMemberRole()        | Target user + trip owner                |

### Design Decisions

- **Polling over WebSockets**: Matches existing patterns, no new infrastructure
- **Event-driven decoupling**: Easy to add new notification types
- **10-second polling**: Balance between real-time feel and server load
- **90-day TTL**: Notifications auto-expire to prevent database bloat
- **Generic metadata field**: Extensible for future notification types

---

## Shared Code Strategy

The `shared/` directory contains TypeScript types and Zod schemas used by both client and server:

```
shared/
├── types/index.ts        # 16 persisted entity interfaces + enums + API response types
├── validations/index.ts  # Zod schemas for REST create/update payloads
├── validations/mcp.ts    # Proposal payloads, previews, cost estimates
├── constants.ts          # Cross-package constants
└── index.ts              # Barrel export
```

**How it's consumed:**

- **Server:** workspace import (`import { CreateTripSchema } from "../../../shared/validations/index.ts"`).
- **Client:** workspace package import (`from "shared/validations"`), transpiled by Next.js via `transpilePackages: ["shared"]`.

There's no npm publishing. Both apps reference the same folder in the monorepo. The server compiles it with `tsc`; the client lets Next.js transpile it.

---

## Activity Time Conflict Detection

When saving an activity (create or update) that includes a `startTime`, the service layer runs a conflict check against all other activities in the same day. The algorithm:

1. Parses 12-hour time strings (`h:mm AM/PM`) into total minutes from midnight
2. Assumes a 60-minute duration if no `endTime` is provided
3. Checks for overlap using `candStart < actEnd && actStart < candEnd`
4. Skips the activity being updated (via `excludeId`) to avoid false self-conflict

If a conflict is detected, **the activity is still saved** the operation is not blocked. The API response includes `warnings: ["time_conflict"]` instead. This non-blocking approach lets users schedule parallel activities (e.g., two people split up) while still surfacing the alert in the UI.

## Map View

The activity tab's map view is a client-side Leaflet map (`react-leaflet`) loaded lazily to avoid SSR hydration issues. Location strings from activities are geocoded via the Nominatim API (OpenStreetMap's free geocoding service). Results are cached in a module-level `Map` object to avoid re-fetching the same location during the same session. Markers are colored by activity type and clustered via `react-leaflet-cluster` to keep the map readable when many activities exist in one area.

## Polls

Polls are stored as their own collection with embedded options inside each poll document. Each option has a `votes` array of user ObjectId references. This is an intentional embed-over-reference decision: votes are always read together with the poll and there's no need to query individual votes independently. The embedded structure means a single document read fetches everything needed to render the full poll UI, including vote percentages and the current user's vote.

Poll status is either `open` or `closed`. Owners/editors can close a poll at any time, setting `status: "closed"` and `winningOptionId`. Once closed, the vote UI disables all option buttons.

## Trip Change Proposals

The MCP write path is a small state machine on `tripchangeproposals`:

```mermaid
stateDiagram-v2
    [*] --> Draft: prepare_trip_change
    Draft --> Approved: traveler approves in Tabi
    Draft --> [*]: expiresAt passes (TTL via purgeAt)
    Approved --> Applied: create_trip / apply_trip_change
    Approved --> Draft: data changed, fresh proposal needed
    Applied --> [*]: purgeAt stays unset as a receipt
```

- **Draft.** The agent stores the exact payload and a preview snapshot. Nothing in `trips` changes.
- **Approval.** `/trip-changes/:id` renders the preview to the traveler who created the proposal. Approving sets `approvedAt`.
- **Apply.** The service re-reads the trip, recomputes the cost estimate, and fingerprints confirmed reservations. A mismatch throws and leaves the proposal approved but unapplied. The traveler must prepare a new one.
- **Idempotency.** `appliedAt` plus `tripId` make a retried `create_trip` or `apply_trip_change` return the same result instead of writing twice.

Deletion has the strictest rules: owner only, and the approval page shows the exact trip name, dates, and the child data the cascade will remove. The fingerprint covers record IDs and `updatedAt`, so a new expense or comment after approval blocks the delete.

## MCP Server

`server/src/mcp/router.ts` mounts `/mcp` and `server/src/mcp/trips.ts` registers the tools:

| Tool | Kind | Behavior |
| --- | --- | --- |
| `list_trips` | Read | Status, text search, date range, cursor pagination |
| `get_trip` | Read | Summary plus optional itinerary, reservations, budget |
| `prepare_trip_change` | Write draft | Create, update, or delete proposal; returns approval URL |
| `create_trip` | Apply | Applies an approved create proposal |
| `apply_trip_change` | Apply | Applies an approved update or delete proposal |

The acting user comes from the OAuth token, never from a tool argument. Tool inputs are strict Zod objects; unknown fields are rejected. The server name in the MCP handshake is `tabi`. The hosted endpoint is `https://tabi.atharvdange.com/mcp`, registered as an MCP server in the production Clerk instance.

Setup, revocation, and the research workflow live in [`docs/mcp.md`](mcp.md).
