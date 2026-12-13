# Tabi: Collaborative Trip Planning Platform

> Last updated: 2026-12-13.

**旅** (tabi) means _journey_ in Japanese. Not travel as in booking tickets, but the whole experience the planning, the chaos, the shared memories. That's what this app is about.

---

## What is Tabi?

Tabi is a collaborative trip planning platform that solves a very specific problem: group trip planning is chaotic. There's a WhatsApp group where links get buried, a Google Sheet that only one person updates, and a post-trip "who owes who" conversation that nobody wants to have.

Tabi brings everything into one place the itinerary, the budget, the files, the checklists, and the reservations and lets the whole group plan together, with role-based access so everyone knows what they can and can't touch.

It also exposes an MCP server, so a compatible agent can research a trip, estimate costs, and prepare changes. The agent cannot write on its own: the traveler approves the exact plan in Tabi first.

---

## Core Features

### Trip Overview

A dashboard tab that surfaces the most important trip information in one glance. Displays stat cards for trip status (upcoming/ongoing/completed with days countdown), duration, member count, and budget usage percentage. A live budget progress bar changes color as spend approaches the limit (mint → amber → red). Below the stat cards: upcoming reservations (next 3), checklist pending item count, active poll previews, and the full member roster with role badges.

### Itinerary Planning

Day-by-day planning with drag-and-drop reordering. When a trip is created with a date range, the server auto-generates Day documents for every date in the range so the skeleton exists immediately. Activities are added per day with time, duration, notes, and category.

**Time Conflict Detection**: When an activity is created or updated with a `startTime`, the server checks for overlapping time ranges against other activities on the same day. If there's an overlap, the API returns the saved activity plus a `warnings: ["time_conflict"]` array so the client can surface an alert to the user without blocking the save.

**Map View**: The itinerary tab includes an interactive map (Leaflet + OpenStreetMap) that geocodes activity locations via the Nominatim API and plots color-coded markers by activity type. Markers cluster at lower zoom levels. Clicking a marker opens a popup with the activity title, type, location, and start time.

**Calendar View**: A month grid shows how full each day is, with activity counts per date. It answers a different question than the list: whether the pace of the trip is realistic.

### Real-time Collaboration

Multiple members can plan together. The app polls the notification inbox every 10 seconds, and TanStack Query invalidates trip queries after each mutation, so changes reach other members on the next fetch. There is no WebSocket layer.

**Comments with Emoji Reactions**: Members can comment on specific days or individual activities. Comments support emoji reactions any member can react with an emoji, and reaction counts are shown inline.

### Polls

A dedicated tab for group decision-making. Editors and owners can create polls with a question and 2–10 options. Members vote by clicking an option the bar fills proportionally to show live vote percentages. Owners/editors can close a poll and declare a winner (automatically set to the leading option, which is overridable). Closed polls are preserved and displayed separately with the winning option marked by a trophy icon.

### Budget Tracking

A dedicated budget tab with expense logging, per-category breakdown, and a visual spending summary. Each expense records who paid, the amount, the category, who shares it, and can optionally be linked to a specific activity or an uploaded file for documentation. The system tracks total planned budget vs. actual spend.

**Splits and settle-up**: The balance matrix reads expenses and settlements together and shows who owes whom. Marking a debt as paid writes a settlement row, which changes the balances without touching the expense ledger. Amounts are plain numbers formatted as INR.

### File Management

All trip-related files (flight confirmations, hotel bookings, visa documents) are uploaded and stored centrally via Cloudinary. Files are attached to the trip not scattered across 7 different chat threads. Access is gated by trip membership, so files are private to the group.

### Checklists

Packing lists, pre-trip TODOs, anything that needs tracking before or during the trip. Per-checklist progress tracking shows completion percentage live.

### Reservations Hub

A structured log for all bookings flights, hotels, car rentals, restaurants. Each entry stores the confirmation number (displayed in monospace for readability), provider, datetime, status, and can be linked to an uploaded file.

### Trip Research with an Agent

Tabi runs an MCP server at `/mcp`, enabled with `MCP_ENABLED=true`. The hosted endpoint is `https://tabi.atharvdange.com/mcp`. A compatible client signs in with the traveler's Tabi account and gets five tools: `list_trips`, `get_trip`, `prepare_trip_change`, `create_trip`, and `apply_trip_change`.

Research is a proposal, not a write. The agent sends the route, stops, stay and transport links, booking checks, and a group cost estimate. Tabi renders that preview on a signed-in approval page. On approval, the agent can apply it. Applying re-reads the trip: if the budget estimate, an untouched day, or a confirmed reservation changed after approval, Tabi rejects the stale proposal and asks for a fresh one.

Research is stored in the trip's `planning` subdocument and shown in Overview as **Trip research**. Day and activity documents still drive the calendar, so an approved plan appears in the normal itinerary.

Setup, supported clients, and the research workflow live in [`mcp.md`](mcp.md).

### Invite System

Members are invited by email. The system handles two cases: if the invitee already has a Tabi account, a pending `tripmember` record is created and the invite is sent via Resend. If they don't have an account yet, a `pendinginvite` document with a signed token is created. When they sign up and accept, the invite is resolved and they're added to the trip automatically. Token expiry is enforced at 7 days.

### Role-Based Access Control

Three roles: **Owner** (full control, can delete the trip, transfer ownership), **Editor** (can create/edit/delete content), **Viewer** (read-only). Permissions are enforced at the API level not just hidden in the UI. Direct API calls can't bypass role restrictions.

**Ownership Transfer**: Owners can transfer ownership to any active member. The process requires acceptance: the owner initiates a transfer which creates a pending request, the target member receives a notification and can accept or decline the transfer. Upon acceptance, the old owner becomes an editor and the target becomes the new owner. All trip members are notified of the change.

**Leave Trip**: Non-owners can leave a trip at any time. Owners must transfer ownership before leaving. When someone leaves, all remaining members are notified.

### Notification System

In-app notifications keep users informed of trip activity. The system supports multiple event types:

- **Ownership changes**: When ownership is transferred or someone leaves
- **Content updates**: New comments, activities, expenses, reservations
- **Member changes**: New invites, role updates

Notifications appear in a **notification center** (bell icon with unread badge) and as **toast notifications** for immediate awareness. The system uses event-driven architecture with 10-second polling, so updates arrive without WebSocket infrastructure.

Notifications auto-expire after 90 days to prevent database bloat.

### Public Trips and Discover

Any trip can be made public and shared as a read-only page. The public view shows the destination, dates, tags and itinerary, but hides budget details, files, checklists, reservations, and members' private data.

**Discover** is the browse page for public trips. It filters by destination, tags, date, duration and traveler count, and shows a cover image and summary before the visitor opens the trip.

---

## Architecture Overview

Tabi consists of three deployable units:

**Client** Next.js 16 (App Router) on Hostinger KVM2. Handles rendering, routing, and client-side state. Uses TanStack Query for server state, Zustand for UI state, React Hook Form + Zod for form management.

**Server** Express.js on Hostinger KVM2, running on Node.js 24 (compiled from TypeScript with `tsc`, managed by PM2). Handles all business logic, data access, file uploads, and the MCP endpoint. Uses a layered architecture: Routes → Controllers → Services → Models.

**Database** MongoDB Atlas (M0 free cluster) via Mongoose 9.x in production; MongoDB 8 as a replica set locally.

Three external services:

- **Clerk** owns authentication entirely. The client uses Clerk's UI components. The server verifies session JWTs and MCP OAuth tokens. User data is synced via webhooks.
- **Cloudinary** handles all media storage. Files always flow client → server → Cloudinary, never directly from the client, so credentials stay server-side.
- **Resend** sends invite email. Locally it is optional; without a key the server logs the message.

MCP clients (Codex CLI, OpenCode) are not part of the deployment. They connect to `/mcp` with a Clerk OAuth token bound to the MCP resource URL.

Deployment detail (units, vhost routing, scaling limits, pipeline) lives in [`system-design.md`](system-design.md). The log of past calls and their reasons lives in [`decisions.md`](decisions.md), with the narrative behind them in [`project-approach.md`](project-approach.md).

### Request Lifecycle

Every authenticated REST request follows this path:

1. Client calls `clerk.session.getToken()` via Axios interceptor
2. Request hits Express with `Authorization: Bearer <JWT>`
3. Global middleware: `httpLogger` → `helmet()` → `hpp()` → `cors()` → `clerkAuth` → `express.json()`
4. Route middleware: `requireAuthentication` → `resolveDbUser` → `requireMembership` → `requireRole` → `validate(schema)`
5. Controller calls the appropriate service function
6. Service executes Mongoose queries against Atlas
7. Response flows back through Express to the client

`requireMembership` returns **403** when a user isn't a member of a trip. A 404 is returned for a genuinely missing resource or a `CastError` from an invalid MongoDB ObjectId. MCP requests bypass this chain and authenticate through the dedicated router.

---

## Database Design

17 collections: `users`, `trips`, `tripmembers`, `pendinginvites`, `days`, `activities`, `comments`, `checklists`, `checklistitems`, `files`, `reservations`, `budgetsettings`, `expenses`, `settlements`, `polls`, `notifications`, `tripchangeproposals`.

The most queried collection is `tripmembers` every single authenticated request to a trip resource hits this collection first to verify membership. The compound index `{ tripId: 1, userId: 1 }` serves both the uniqueness constraint and the permission check in a single lookup.

Key design decisions:

- **Hard deletes only.** Soft deletes add complexity (filtering `deletedAt: null` everywhere) that isn't justified at this scope. Trip deletion cascades via `deleteTripCascade` inside a transaction.
- **`pendinginvites` vs `tripmembers status: "pending"`.** Invites to existing users create a pending `tripmember` record. Invites to unknown emails create a `pendinginvite` with a signed token. This avoids creating user records for people who never sign up.
- **Days auto-generated on trip creation.** When a trip is created with a date range, the server creates one Day document per calendar date. Shrinking the range removes days and their children, and prunes matching research entries.
- **Shared Zod schemas.** Both client and server import validation schemas from `shared/validations/`. Client-side validation and server-side validation stay in sync.
- **Proposal receipts.** MCP writes store the exact payload and preview in `tripchangeproposals`. Applied proposals keep a receipt for idempotent retries; unapplied ones expire.

Collection names are the Mongoose defaults, lowercased and pluralized. The real names have no underscores.

---

## Security

- **Authentication**: Clerk JWTs verified on every request. No custom token tables, no refresh token logic on the server Clerk handles all of it.
- **Authorization**: Two-layer model. Membership check (are you in this trip?) then role check (do you have permission for this action?). Both enforced in Express middleware, not just the UI.
- **Input validation**: Every payload validated twice React Hook Form + Zod on the client for UX, and Zod middleware on the server for security. Same schema, both layers.
- **File uploads**: Cloudinary credentials are server-only. No signed upload URLs sent to clients. All uploads are proxied through Express.
- **Environment separation**: Client only has `NEXT_PUBLIC_*` variables. All secrets (Clerk secret, MongoDB URI, Cloudinary credentials) live on the server only.
- **MCP write approval**: An agent can only draft a change. Applying requires a signed-in approval, and the apply step re-checks the data the proposal depended on.
- **MCP token checks**: Only Clerk `oauth_token` values are accepted, with the MCP resource URL as audience, a verified issuer, the `profile` scope, and an origin check. Session and machine tokens are rejected.
