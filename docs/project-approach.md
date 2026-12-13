# Project Approach

> Last updated: 2026-12-13.

Decision entries distilled from this file and the git log live in [`decisions.md`](decisions.md). This file keeps the narrative; that file is the log future readers check before undoing a call.

## Starting Point: Define the Problem Precisely

The temptation with a "collaborative trip planner" is to build something generic. I deliberately narrowed the scope to one specific pain point: **the communication overhead of planning a group trip**. The WhatsApp chaos, the shared spreadsheet nobody maintains, the post-trip money awkwardness. Tabi is built to eliminate exactly those three things not to be a travel discovery or booking platform.

This constraint shaped every technical decision that followed.

---

## Architecture Decision: Separate API, Not Next.js API Routes

The first real decision was whether to use Next.js API routes or a separate Express server. I went with a separate Express server on Node.js 24 for three reasons:

**Independent deployment.** Both the API and frontend run on Hostinger KVM2 under one nginx front end. The client rewrites `/api` to the server, so CORS stays simple and both processes can restart without a rebuild of the other.

**Explicit middleware control.** The security middleware stack `helmet()` → `hpp()` → `cors()` → `clerkAuth` → `requireAuthentication` → `resolveDbUser` → `requireMembership` → `requireRole` → `validate(schema)` needs to be explicit, ordered, and testable. Next.js API routes don't provide this level of control. Express does.

**Testability.** The Express `app` object can be imported directly by Supertest without starting a server, making integration tests fast and without port conflicts. This matters for writing reliable tests around the permission system.

The trade-off is two deployment pipelines and CORS configuration. That's an acceptable cost for a project of this scope.

---

## Authorization: 403 for Non-Members

When a user requests a trip they're not a member of, the API returns **403**. A 404 is only returned when the URL contains an invalid MongoDB ObjectId (a `CastError`), which is a separate concern handled in the error catch path.

Since trip IDs are MongoDB ObjectIds (not sequential integers), enumeration is hard already. The `requireMembership` middleware returns 403 for "you're not a member" and relies on the CastError handler returning 404 for genuinely non-existent trip IDs.

---

## State Management: Three Domains, Three Tools

The client state is split into exactly three non-overlapping domains:

**Server state** → TanStack Query. Everything fetched from the API. Trips, days, activities, members, expenses, files. Mutations go through `useMutation` and invalidate the appropriate query keys on success. A centralized key factory (`lib/queryKeys.ts`) ensures consistent cache invalidation across the app.

**UI state** → Zustand. Things that don't come from the server: which day tab is active and open (`tripStore`), and the unread notification count (`notificationStore`). Lightweight, no reducers, no boilerplate.

**Form state** → React Hook Form + Zod. Every form is uncontrolled until submit, validated against the same Zod schemas that the server uses. The shared schema lives in `shared/validations/` it's imported by both the Next.js client and the Express server, so client and server validation are never out of sync.

These three tools never cross their domain boundaries. That constraint is enforced by convention, but it's stated explicitly in the codebase architecture notes so every contributor knows the rule.

---

## Invite System: Two Paths

The invite system has a complexity worth explaining. There are two fundamentally different cases:

**Case 1: Inviting an existing Tabi user.** A `tripmember` document is created with `status: "pending"`. An email is sent with accept/decline links. When accepted, the status flips to `"active"`. Simple.

**Case 2: Inviting someone who doesn't have a Tabi account yet.** Creating a pending `tripmember` record for a user that doesn't exist yet would require creating a placeholder user record, which creates orphaned data if they never sign up. Instead, a `pendinginvite` document is created with a signed token and the invitee's email. When they sign up via Clerk and accept the invite, the `pendinginvite` is looked up by token, the user's email is matched, and they're added as a member. The token expires after 7 days and is invalidated on use.

This dual-path approach avoids polluting the users collection with accounts for people who may never join.

---

## File Uploads: Always Proxied

Files never go client → Cloudinary directly. Every upload goes client → Express → Cloudinary. This is a deliberate choice:

1. Cloudinary credentials never leave the server.
2. The server can enforce MIME type validation before the upload reaches Cloudinary.
3. The server owns the MongoDB record, so clients cannot attach arbitrary URLs or skip the trip permission check.

The upload is not a single atomic operation across Cloudinary and Mongo. The asset uploads first, then `File.create` writes the metadata. If the database write fails, the Cloudinary asset is orphaned; a periodic cleanup or a compensating delete would close that gap.

When a file is deleted, the server calls `cloudinary.uploader.destroy()` with the public ID and `resourceType` first, then removes the database record. A failed destroy throws instead of leaving a document that points at a missing asset.

---

## Database: Index-First Design

The database indexes weren't an afterthought. The access patterns were defined first, and indexes were designed around them:

The hottest query in the system "is this user a member of this trip?" runs on every single authenticated request to a trip resource. The compound index `{ tripId: 1, userId: 1 }` on `tripmembers` serves this query and also enforces the uniqueness constraint. One index, two jobs.

The dashboard query ("all active trips for this user") hits `tripmembers` with `{ userId: 1, status: 1 }` not the `trips` collection. The client doesn't fetch trips by `createdBy`; it fetches trip memberships first, then populates the trip details. This means the `tripmembers` collection is the access gateway for nearly all trip data.

---

## Multi-Collection Writes Use Transactions

MongoDB's lack of foreign keys means several operations touch four or more collections at once. Trip creation writes a trip, an owner membership, the day documents and sometimes a budget setting. Deleting a trip touches thirteen trip-scoped collections, the checklist items and the trip itself. Applying an MCP proposal can replace days, activities, comments, expenses and research in one step.

Those writes run in a transaction. If the last write fails, the earlier ones roll back instead of leaving a half-created trip or orphaned activities. The local Compose Mongo runs as a single-node replica set because standalone `mongod` rejects sessions.

One rule came out of debugging this: every operation inside a transaction shares one session, and the driver does not support parallel operations on a session. The cascade helpers await each write in order. `Promise.all` looks faster and fails at runtime.

---

## Agent Access: Propose, Approve, Apply

MCP was the first feature where the actor might be an agent acting for a person. A shared API key would have been less code and the wrong model: any client holding it could edit any trip silently.

The flow splits intent from execution:

1. `prepare_trip_change` stores the exact payload and a preview snapshot in `tripchangeproposals`.
2. The traveler opens a signed-in Tabi page and approves that exact preview.
3. `create_trip` or `apply_trip_change` re-reads the trip, the cost estimate and confirmed reservations. If any changed after approval, the apply fails and asks for a new proposal.

Applying is idempotent. A retried call returns the same trip or receipt instead of writing twice. The proposal keeps `payload` and `previewSnapshot` immutable so the approval cannot drift from what the agent intended.

The route is enabled per environment with `MCP_ENABLED` and a canonical `MCP_RESOURCE_URL`, and the keys are checked against the instance that issued them. Shipping it without that check would let a production key through a path only exercised with development tokens.

---

## What Was Built First

The development order was intentional:

1. **Auth + middleware stack first.** Get Clerk integration, JWT verification, `resolveDbUser`, `requireMembership`, and `requireRole` working before building any feature. Every subsequent feature inherits a solid permission system for free.
2. **Trip CRUD + member management.** The core entity and the invite/accept flow.
3. **Itinerary.** Days auto-generated on trip creation, activities per day, drag-to-reorder.
4. **Budget.** Expense logging, category breakdown.
5. **Files, checklists, reservations.** Parallel features that share the same permission infrastructure.
6. **Frontend.** Built on top of stable API contracts, not simultaneously with them.
7. **Polls, notifications, ownership transfer.** Group decisions and the events that keep members informed.
8. **Splits and settle-up.** The balance matrix reads expenses and settlements together.
9. **Public trips and Discover.** Read-only sharing plus a browse surface for public trips.
10. **MCP.** Research, proposals and approvals on top of the same services.

This order meant the permission model was never retrofitted it was there from the first route.
