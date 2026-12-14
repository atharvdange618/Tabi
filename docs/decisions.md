# Decisions

A log of calls a future reader might question, with the reason for each. Read an entry before you undo it. `architecture.md` covers how the parts fit, and this file covers why.

## Adding an entry

Add a new entry at the bottom with the next number, and never renumber. When a call changes, leave the old entry where it is. Set its status to `Superseded by D-0NN` and write the new call as a new entry. Use this shape:

```
## D-0NN: Short name of the call

**Date:** YYYY-MM-DD · **Status:** Accepted | Open | Superseded by D-0NN

**Context.** What forced a choice.
**Decision.** What we chose.
**Rejected.** What else we looked at, and why not.
**Consequences.** What this costs, and what it means for future work.
**Revisit if.** The change in the world that would reopen it. Optional.
```

Entries D-001 to D-035 were backfilled on 2026-12-13 from the git log (211 commits, 2026-03-01 to 2026-12-02), `project-approach.md`, `project-learnings.md`, and the trade-off sections of `architecture.md`. 67 commits were decision-shaped and feed these entries. The other 144 carried no recorded call (feature and UI implementation, bugfixes, chores, docs, refactors) and were skipped, along with a few tooling swaps whose reasons nobody recorded and which cost nothing to reverse. Where nobody wrote down a date or a reason, the entry says so.

---

## D-001: Separate Express API and Next.js client

**Date:** 2026-03-02 (`5fea935`, `0bcbea0`) · **Status:** Accepted

**Context.** Scope was narrowed to one pain point, group trip communication overhead, not travel discovery or booking (`project-approach.md`). Trip pages also need server-side metadata for OG sharing links.
**Decision.** A separate Express server owns the API, and the Next.js App Router client owns rendering. The server ran on Bun at this point; the runtime call changed in D-026.
**Rejected.** Next.js API routes, because the middleware order needs to be explicit and testable and Supertest can import the Express `app` object without starting a server. Pages Router and plain React, because App Router provides the Metadata API, Server Components, route groups, and streaming (`architecture.md` trade-off table).
**Consequences.** Two deployable units means CORS configuration and two pipelines, accepted at this scale. App Router costs a steeper learning curve and `'use client'` wrappers on libraries that touch browser APIs.

**Update, 2026-10-18.** The Bun runtime half of this entry is superseded by D-026. The separate API itself stands.

## D-002: MongoDB with index-first model design

**Date:** 2026-03-02 (`0bcbea0`, `bbdb196`, `31597e4`) · **Status:** Accepted

**Context.** Trip data is hierarchical (trip, days, activities). Thirteen Mongoose models with indexes and validation landed in one commit.
**Decision.** MongoDB document model, with indexes designed around the access patterns first. The permission check `{tripId: 1, userId: 1}` on `tripmembers` also enforces uniqueness, and the dashboard query goes through `tripmembers` with `{userId: 1, status: 1}` rather than trips by creator.
**Rejected.** PostgreSQL. The MERN constraint set the stack, and the document model maps to the hierarchy anyway; Atlas M0 was free, which mattered for a hackathon build (`architecture.md`).
**Consequences.** No foreign key constraints. Referential integrity lives in the service layer, including hand-written cascade deletes. Single API server writes keep that safe in practice.

## D-003: Shared types and Zod schema package

**Date:** 2026-03-02 (`e3d0912`) · **Status:** Accepted

**Context.** Client-side form validation and server-side payload validation must agree, or the client accepts what the server rejects.
**Decision.** One `shared/` workspace package holds the types and Zod schemas both sides import (`project-learnings.md`).
**Rejected.** Separate client and server schemas. The learnings file records the failure mode directly: update one layer, forget the other, ship the divergence.
**Consequences.** A schema change is one edit in one file and both layers move together. Imports moved to the `shared` package name on 2026-03-06 (`bd6df5a`).

## D-004: Test database runs as a replica set

**Date:** 2026-03-02 (`1356f3e`), 2026-03-03 (`d40916c`) · **Status:** Accepted

**Context.** Server tests need a MongoDB, and multi-collection writes need transactions.
**Decision.** Vitest with an in-memory Mongo (`1356f3e`), then replaced with `MongoMemoryReplSet` (`d40916c`) because a standalone `mongod` rejects transaction sessions.
**Rejected.** The single-node in-memory server from `1356f3e`, superseded by the replica set in this same entry.
**Consequences.** Local development needs the same replica-set shape (see D-027). Test setup runs `fileParallelism` off because suites share one in-memory database.

## D-005: Permission middleware before any feature

**Date:** 2026-03-03 (`b5a80b6`) · **Status:** Accepted

**Context.** Every feature after this one (expenses, files, checklists, reservations) needs membership and role checks on its routes.
**Decision.** Build `requireAuthentication`, `resolveDbUser`, `requireMembership`, and `requireRole` before building features.
**Rejected.** Not recorded.
**Consequences.** Later routes inherit permissions by applying one or two middleware. The learnings file records that this felt like over-engineering and was not: there was never a moment of having to retrofit auth onto a finished feature.

## D-006: 403 for non-members, 404 only for malformed IDs on the permission path

**Date:** 2026-03-03 (`b5a80b6`, `da37699`) · **Status:** Accepted

**Context.** Trip IDs are MongoDB ObjectIds, not sequential integers, so enumeration is already hard. The question is what a signed-in non-member should hear.
**Decision.** `requireMembership` returns 403 when the user is authenticated but not a member. A malformed ObjectId caught as a `CastError` on that path returns 404 (`permissions.ts`).
**Rejected.** Collapsing "not a member" and "no such trip" into one 404.
**Consequences.** The client can tell "you don't have access" from "invalid ID". A valid-but-nonexistent trip ID also returns 403, since no membership row exists for it. The blanket version of this rule ("404 only for invalid ObjectId") is wrong since D-032; the split is by path, not by error type alone.

**Update, 2026-10-20.** The global error handler now returns 400 for `CastError` and `BSONError` (D-032). The permission path still returns 404 for the same error. Both coexist and a test expects both (`trips.test.ts`).

## D-007: Clerk owns auth, Svix webhooks sync users

**Date:** 2026-03-03 (`55145a0`, `43913a2`) · **Status:** Accepted

**Context.** Clerk packages entered at setup on 2026-03-02. Database rows must exist for every signed-in user before membership logic can run.
**Decision.** Clerk owns authentication entirely: client UI components and sessions, server JWT verification, and a webhook route (Svix-verified, raw body) that creates and updates DB users on `user.created` and `user.updated`.
**Rejected.** Custom auth. The trade-off table in `architecture.md` gives the reasons: no password hashing, no session tables, no refresh token rotation in this codebase.
**Consequences.** Zero auth backend code. Vendor lock-in on identity, and the free tier caps at 10k MAU (`architecture.md`).

## D-008: Winston and Pino both stay in the logging stack

**Date:** 2026-03-03 (`c303449`) · **Status:** Accepted

**Context.** Not recorded.
**Decision.** Integrate winston and pino together rather than picking one logger.
**Rejected.** Not recorded.
**Consequences.** Current `logger.ts` splits the work: winston owns app and file logging with rotation, `pino-http` owns structured request logs. A reader who finds this odd should know the split is deliberate from the first week, not drift. The reason for keeping both is not recorded in any commit or note.

## D-009: Typed environment validation at startup

**Date:** 2026-03-04 (`3953102`) · **Status:** Accepted

**Context.** Ad-hoc startup env checks existed from 2026-03-03 (`6f20def`).
**Decision.** Refactor env handling into typed validation (`server/src/lib/env.ts`).
**Rejected.** The ad-hoc startup checks, superseded here.
**Consequences.** Reason beyond the commit subject is not recorded. The current shape validates with Zod and fails fast on missing variables (`env.test.ts` covers it).

## D-010: Dual-path invites for known and unknown emails

**Date:** 2026-03-04 (`32f8f49`, `c540085`) · **Status:** Accepted

**Context.** An invitee may already have an account, or may never sign up.
**Decision.** Existing user: a pending `tripmember` row plus email links. Unknown email: a `pendinginvite` document with a signed token (unique, 7-day TTL), matched by email when the person signs up and accepts.
**Rejected.** `pendinginvite` for everyone, which the learnings file records as iteration one: it created orphaned pending-invite records for existing users and made the accept flow awkward. Placeholder user records for people who never join (`project-approach.md`).
**Consequences.** The users collection holds no half-accounts for people who never sign up. Cost was a second iteration to land the routing rule.

## D-011: Multi-collection writes run in transactions

**Date:** 2026-03-04 (`c97d714`, `6ce9663`) · **Status:** Accepted

**Context.** With no foreign keys, trip creation, deletion, and invites each touch several collections. A failure midway through sequential writes leaves children deleted while the trip still shows, or half a trip created.
**Decision.** Transaction handling in `createTrip`, `deleteTripCascade`, and `inviteMember`, all writes sharing one session.
**Rejected.** Unguarded sequential writes.
**Consequences.** Writes commit or vanish together, at the cost of requiring a replica-set Mongo in every environment (D-004, D-027). One rule from later debugging belongs here: helpers inside a transaction await each write in order, because the driver rejects parallel operations on one session and `Promise.all` fails intermittently (`project-learnings.md`). No single commit in the log names that fix.

## D-012: No currency field on money records

**Date:** 2026-03-04 (`583cde0`) · **Status:** Accepted

**Context.** `BudgetSettings` and `Expense` initially carried a currency field.
**Decision.** Remove it from the models and schemas.
**Rejected.** Not recorded.
**Consequences.** Amounts are plain numbers in one unit per trip, formatted as INR by the client (`database-design.md`). Multi-currency trips would reopen this entry.

## D-013: File uploads are proxied through the server

**Date:** 2026-03-04 (`e008b2e`) · **Status:** Accepted

**Context.** Files attach to trips, so every upload needs a membership check and metadata record.
**Decision.** Uploads flow client to Express to Cloudinary. The client never receives Cloudinary credentials and never uploads directly.
**Rejected.** Client to Cloudinary direct uploads (`project-approach.md`).
**Consequences.** The server enforces MIME validation and permissions before anything reaches Cloudinary, and owns the `files` record. The upload-then-insert sequence is not atomic across Cloudinary and Mongo, so a failed insert orphans an asset. Deletes run the other way: Cloudinary destroy first, and a failure throws with the document left in place.

## D-014: Just-in-time user resolution with an email fallback

**Date:** 2026-03-05 (`9ee4b18`, `df1e450`) · **Status:** Accepted

**Context.** The Clerk session must resolve to a DB user on API calls, including when the webhook has not landed yet.
**Decision.** Resolve the DB user just in time during auth middleware. On 2026-03-08 (`df1e450`) both the JIT upsert and the webhook create catch the duplicate-key error (E11000) and fall back to updating by email.
**Rejected.** Not recorded.
**Consequences.** A webhook racing the first API call no longer crashes user creation when a record with that email already exists.

## D-015: Three state domains, three tools

**Date:** 2026-03-05 (`5fea935`, `e3d0912`, `c6ebaaa`) · **Status:** Accepted

**Context.** Client state mixes data from the server, UI-only state, and form state, and each kind changes for different reasons.
**Decision.** TanStack Query owns server state, Zustand owns UI state (`tripStore`: active day and tabs; `notificationStore`: unread count), and React Hook Form with Zod owns form state. The boundary is convention, stated in `project-approach.md` and `architecture.md`.
**Rejected.** Letting the tools cross domains, for example server data copied into Zustand.
**Consequences.** Form validation reuses the shared schemas from D-003, so client and server validation cannot diverge. A general UI store for sidebar and palette state existed early and was deleted on 2026-03-06 (`cb9ca62`); the two surviving stores are the whole UI-state surface.

## D-016: Polling for live updates, not WebSockets

**Date:** 2026-03-06 (`fe22264`, `75932e6`, `a498d31`) · **Status:** Accepted

**Context.** Several members edit the same trip, and changes need to reach other members.
**Decision.** Poll instead of pushing. The first pass used 30 second stale times and refetch intervals (activities, comments), with the notifications interval reduced on 2026-03-10. Mutations invalidate TanStack Query keys so the editor sees their own change immediately.
**Rejected.** WebSockets or SSE. `project-learnings.md` records this as deferred due to time, not complexity, and `architecture.md` notes polling matches existing patterns with no new infrastructure.
**Consequences.** Other members see changes on the next fetch or poll tick, not instantly. Current hooks poll at 10 seconds; the commit that set that value for activities and comments is not identifiable in the log. **Revisit if** collaboration starts to feel laggy enough that members talk over each other in the UI.

## D-017: Expense splits computed among current members

**Date:** 2026-03-06 (`6a6e260`) · **Status:** Superseded by D-028

**Context.** Shared expenses need per-person balances and settle-up records.
**Decision.** Compute pairwise split balances among the trip's current members at viewing time.
**Rejected.** Not recorded.
**Consequences.** Held until 2026-10-20, when the viewing-time rule produced wrong ledgers for late joiners and departed members (D-028).

## D-018: One unified tab page per trip

**Date:** 2026-03-07 (`cb6d98a`) · **Status:** Accepted

**Context.** Trip detail was split across per-section sub-routes with a standalone sidebar layout.
**Decision.** Single `/trips/[id]` page with tabs. Legacy sub-route pages and standalone content components were removed in the same commit.
**Rejected.** Separate sub-routes per section.
**Consequences.** Reason beyond the refactor description is not recorded. The tab structure is now the organizing shape of the whole trip UI (`architecture.md` component organization).

## D-019: Public trips behind an `isPublic` flag

**Date:** 2026-03-07 (`819d855`, `92729d2`, `3f77a6d`, `de37dcd`) · **Status:** Accepted

**Context.** Trips needed read-only sharing outside the membership boundary.
**Decision.** An `isPublic` flag on the trip, a public read endpoint, and a server-rendered read-only `/public/[id]` page (`3f77a6d` body). Private trips hit a `PublicTripError` path (`de37dcd`, 2026-03-08).
**Rejected.** Not recorded.
**Consequences.** The public page shows destination, dates, tags, and itinerary, and hides budget, files, checklists, and member data. Discover (D-025) builds on this flag.

## D-020: PDF uploads via base64 data URI

**Date:** 2026-03-08 (`9a1b2fa`) · **Status:** Accepted

**Context.** PDF support needed the proxied upload path (D-013) plus inline preview in the client.
**Decision.** Switch file upload from streamifier `upload_stream` to a base64 data URI upload, with a 20 MB multer limit and `react-pdf` preview.
**Rejected.** Streamifier streaming upload.
**Consequences.** The commit body states Bun's stream compatibility with Cloudinary as the reason. That rationale is superseded by D-026; the data-URI method remains current in `file.service.ts`.

**Update, 2026-10-18.** Only the Bun rationale died. The upload method stands.

## D-021: Event-driven notifications with a 90-day TTL

**Date:** 2026-03-10 (`2b08218`, `d8d5de1`) · **Status:** Accepted

**Context.** Ownership changes, members leaving, comments, and expenses all need to notify the right people without services calling each other directly.
**Decision.** A type-safe `NotificationEmitter` singleton; services emit events, `notification.service.ts` registers listeners at startup and bulk-creates notifications. Records expire after 90 days by TTL index.
**Rejected.** Not recorded.
**Consequences.** New event types slot in without touching the emitting services (`architecture.md` event table). The client polls the inbox every 10 seconds (D-016).

## D-022: Ownership transfer and leave trip, first version

**Date:** 2026-03-10 (`205141b`, `71033c4`) · **Status:** Superseded by D-030

**Context.** Owners need a way to hand over a trip, and non-owners need a way to leave. An owner who leaves without transferring would strand the trip.
**Decision.** Phase 2 ownership transfer and leave-trip flows, with shared types and UI following.
**Rejected.** Not recorded.
**Consequences.** The transfer semantics changed later: the pending-and-accept flow (D-030) replaced the first version's behaviour on 2026-10-18 to 2026-10-20.

## D-023: Poll votes embedded in the poll document

**Date:** 2026-03-14 (`abd5083`) · **Status:** Accepted

**Context.** Votes are always read together with the poll question and options.
**Decision.** Embed options in the poll, each with a `votes` array of user references.
**Rejected.** A separate votes collection or per-vote references.
**Consequences.** One document read renders the full poll UI with percentages and the viewer's state. The cost is write contention on one document, which D-029 later had to fix properly.

## D-024: Activity time conflicts warn, never block

**Date:** 2026-03-14 (`0754197`) · **Status:** Accepted

**Context.** Overlapping activities can be legitimate: two subgroups splitting up for the afternoon.
**Decision.** Save the activity and return `warnings: ["time_conflict"]` when the service-layer overlap check fires (60 minute assumed duration when no end time is set, self excluded on update).
**Rejected.** Blocking the save on conflict.
**Consequences.** The UI surfaces an alert and the user decides. Parallel scheduling stays possible (`architecture.md`).

## D-025: Discover feed over public trips, with tags

**Date:** 2026-03-17 (`7e42ff3`, `c4f0bcc`, `ce48c98`, `b30f955`) · **Status:** Accepted

**Context.** Public trips (D-019) needed a browse surface instead of a link-only existence.
**Decision.** Tags on Trip and PublicTrip with compound discover indexes, a public no-auth `GET /trips/discover` with search, destination, tag, and duration filters, skip/limit capped at 50, and client infinite scroll.
**Rejected.** Not recorded.
**Consequences.** `/discover` is marked public in the Clerk proxy (`b30f955` body), and the dashboard query stays on `tripmembers`, not on the public indexes.

## D-026: Bun replaced by pnpm and Node 24

**Date:** 2026-10-18 (`420d9f6`, `1e96d33`) · **Status:** Accepted

**Context.** The server ran on Bun from 2026-03-02 (`0bcbea0`: `bun --watch`, `bun.lock`). Mongo transactions, OAuth, and webhooks were already making the runtime the riskiest moving part.
**Decision.** pnpm workspace (`pnpm-workspace.yaml`, `pnpm-lock.yaml` seeded from `bun.lock` so installed versions stay put). The server compiles with `tsc` to `dist/` and runs on Node 24 with `--env-file-if-exists`; dev runs `tsc --watch` and `node --watch` in parallel. pnpm also gained build-script allowlists, a 7 day wait before installing new releases, and provenance downgrade rejection, with six exact older versions excluded (`420d9f6` body).
**Rejected.** Staying on Bun workspaces and runtime.
**Consequences.** Express, Mongoose, Multer, Clerk, and the MCP SDK are now tested against Node first, and PM2 needs no special interpreter. `project-learnings.md` puts it as: the runtime should be the least interesting choice in the stack. Two follow-ups: `thread-stream` bumped to 4.2.0 so `node --watch` stops crashing pino (`1e96d33`), and the PM2 config was committed to the repo (`ab26074`, 2026-10-23) after a hand-saved PM2 entry kept running Bun.

**Update, 2026-10-18.** This supersedes the runtime halves of D-001 and D-020. Neither entry's actual decision changes.

## D-027: Docker Compose local stack with watch sync

**Date:** 2026-10-18 (`ecfd12e`, `52b0013`) · **Status:** Accepted

**Context.** On Windows, bind mounts do not forward file events reliably and host `node_modules` hold Windows binaries the Linux containers cannot use (`ecfd12e` body).
**Decision.** `docker compose up --watch` runs Mongo, server, and client from the one workspace image. Mongo runs as a single-node replica set (`rs0`) because the server uses transactions, bound to loopback only since it has no auth (`52b0013`). Watch sync pushes source changes into the containers; package and lockfile changes rebuild.
**Rejected.** Bind-mount development on the Windows host.
**Consequences.** Local dev matches production's replica-set requirement. Production itself never uses Compose; PM2 and nginx run both processes on the VPS (`system-design.md`).

## D-028: Expense splits snapshot who was a member at creation

**Date:** 2026-10-20 (`3aa33c9`) · **Status:** Accepted

**Context.** Splits divided an expense among whoever was a member at viewing time. Late joiners owed shares of expenses from before they joined, and departed members' shares vanished from the ledger (commit body).
**Decision.** Store `splitAmong` on the expense (active members at creation), keep former members in the ledger flagged as such, and backfill old expenses from members' `joinedAt`. The same commit validates `paidBy`, `activityId`, and `fileId` against the trip.
**Rejected.** Current-members-at-viewing splits (D-017).
**Consequences.** Balances are stable as membership changes. Settlements still fold in on read, so settle-up behaviour is unchanged.

## D-029: Poll voting writes atomically, not read-modify-write

**Date:** 2026-10-20 (`765c10e`) · **Status:** Accepted

**Context.** Voting read the poll, rebuilt the options array in JS, and wrote it back. A test reproduced the loss: 1 of 6 concurrent votes surviving (commit body). The embedded-votes design from D-023 made this the botched-write path.
**Decision.** One pipeline update matching an open poll that contains the option. Closing validates the winning option and the open status in the same spirit.
**Rejected.** Read-modify-write of the whole options array from application code.
**Consequences.** Concurrent votes no longer overwrite each other. The accepted cost is a stricter close path: closing while votes land is serialized by the same atomicity.

## D-030: One pending ownership transfer per trip, enforced by a partial unique index

**Date:** 2026-10-20 (`ebbacdf`, `bbb6f3d`) · **Status:** Accepted

**Context.** Two simultaneous transfer requests could both pass an application-level "nothing pending" check. The first version of transfer (D-022) also had no accept step worth the name; tests already expected the pending/accept flow by 2026-10-18 (`8faf98e`), though the implementing commit is not identifiable by subject in the log.
**Decision.** Starting a transfer notifies the target; "you are now owner" fires only on accept; a cancel endpoint clears the pending state. A partial unique index on `tripmembers.tripId` (where `pendingOwnershipTransfer` exists) rejects the second concurrent write with 409. Removing a pending member also deletes their invite (`ebbacdf` body).
**Rejected.** Application-level pending check alone, and immediate transfer without acceptance.
**Consequences.** Exactly one owner per trip holds under concurrency, and the database, not the service, is the guard. This completes the reversal of D-022.

## D-031: Nested resources are scoped to their URL trip

**Date:** 2026-10-20 (`ba6b4d5`, `c7e772f`) · **Status:** Accepted

**Context.** Comment update, delete, and react trusted IDs from the request body, and cover handling trusted a client-supplied `coverImageUrl`. A member of one trip could act on another trip's nested records (`ba6b4d5` body).
**Decision.** Comment actions must match the URL trip ID, and targets and parents must belong to that trip. The trip schema rejects client-supplied `coverImageUrl`; cover replacement destroys only old covers under `tabi/covers/`. Trip deletion now also cleans settlements, polls, notifications, and Cloudinary assets in the cascade.
**Rejected.** Trusting nested IDs or client-supplied URLs.
**Consequences.** Cross-trip writes by ID are closed at the service layer. The permission middleware (D-005, D-006) still runs first; this entry is the second wall behind it.

## D-032: Validation errors return 400, unknown 500s hide their message

**Date:** 2026-10-20 (`6dec03b`) · **Status:** Accepted

**Context.** Mongoose `ValidationError` and malformed ObjectIds fell through to the generic handler and returned 500. Unknown errors shipped raw messages to clients.
**Decision.** `ValidationError` maps to 400 with the first field message, `CastError` and `BSONError` map to 400 "Invalid ID format", and unknown errors return a generic message unless `NODE_ENV` is development.
**Rejected.** Fall-through to 500 with raw error text (commit body).
**Consequences.** Clients get a usable reason for bad payloads and nothing internal for server faults. This partially supersedes D-006: the global handler now answers 400 where the permission path still answers 404 for the same error class, and both behaviours are covered by tests.

## D-033: TypeScript pinned at 6.0.x for typescript-eslint support

**Date:** 2026-10-20 (`03dc658`) · **Status:** Accepted

**Context.** TypeScript 6.0 declares `RegExp.escape`, which Node 24 ships. typescript-eslint 8.56 supported only TS below 6.0, and 6.1 was unsupported by the then-current release (commit body).
**Decision.** Pin `typescript` to `~6.0.3` and bump `typescript-eslint` to 8.71.
**Rejected.** TypeScript 6.1 (unsupported), typescript-eslint 8.56 (pre-6.0 support only).
**Consequences.** Newer lint rules flagged casts across the codebase, fixed in the same commit. The pin is a ceiling, not a preference: unpin when the lint side catches up.
**Revisit if.** typescript-eslint ships support for the newer TS line, then the pin can move with the rest of the toolchain in one change.

## D-034: Static OG image replaces the dynamic OG route

**Date:** 2026-10-22 (`e13ca56`, `476c017`) · **Status:** Accepted

**Context.** A dynamic `/api/og` route existed from the SEO pass (`476c017`) and was still being lint-fixed in March. Nothing in the log after that explains keeping it.
**Decision.** Every page points at the static `/og-image.png`. The `/api/og` route and its helper were removed.
**Rejected.** The dynamic OG route. The reason for abandoning it is not recorded.
**Consequences.** `/api/og` no longer needs to be a public proxy route (commit body), which simplifies the client proxy matcher.

## D-035: MCP writes go through propose, approve, apply

**Date:** 2026-12-02 (`73fba48`, `0c37656`, `3eec073`) · **Status:** Accepted

**Context.** An MCP-capable agent acting for a traveler needs web research and multi-step writes, but a valid token proves identity, not approval of one specific change (`project-learnings.md`).
**Decision.** Read tools run with the traveler's Clerk OAuth identity at `/mcp`. Write tools only prepare a `TripChangeProposal` storing the exact payload and a preview snapshot, and return an approval URL. On the signed-in approval page the traveler approves that exact preview. Apply re-reads the trip, its cost estimate, and its confirmed reservations, and fails asking for a fresh proposal if any changed. Apply is idempotent via `appliedAt` plus `tripId`. D-026-era hardening followed in the same day's commits: the router mounts in production on `MCP_ENABLED` with `MCP_RESOURCE_URL` required and keys checked against one Clerk instance (`0c37656`), and approvals were enabled in production (`3eec073`).
**Rejected.** A shared API key, which any holder could use to edit trips silently, and broad write scopes such as `trips:write`, which approve everything in general and no specific change in particular (`project-approach.md`, `architecture.md`).
**Consequences.** The flow takes two calls and one browser step, and that friction is the point. Cost is the proposal state machine and Clerk OAuth machinery. Setup, clients, and the research workflow live in [`mcp.md`](mcp.md); the collection design lives in [`database-design.md`](database-design.md#17-trip-change-proposals).

## D-036: Splits computed in integer paise and simplified to net transfers

**Date:** 2026-12-14 · **Status:** Accepted

**Context.** Shares were floats, only the final net was rounded, and the 0.005 settled cutoff sat exactly at the largest rounding residual. A share landing on half a paisa (for example 509.35 split two ways) left a phantom reverse debt of 0.01 after every displayed split was settled. Output was also pairwise, so a debt cycle (A owes B, B owes C, C owes A) showed three debts for people who were even overall. Legacy expenses without `splitAmong` fell back to whoever was a member now, which charges late joiners, the behaviour D-028 rejected.
**Decision.** `computeSplits` works in integer paise: each expense's total is rounded to paise, split as a base share plus one extra paisa for the earliest participants, and settlements fold into per-user net positions in paise. The positions are matched greedily into at most n - 1 transfers. Expense and settlement amounts must have at most 2 decimal places. Legacy expenses without `splitAmong` use the members who had joined by creation time, the same rule as `backfillSplitAmong`; an explicit empty `splitAmong` charges nobody.
**Rejected.** Keeping float shares and raising the settled cutoff to hide sub-paisa nets. That hides the phantom but still lets displayed shares sum to more than the expense, and leaves non-paise amounts in the ledger.
**Consequences.** Settling every displayed split now reaches exactly zero, and canceling chains show nothing. Displayed splits are net transfers, so a settlement can name someone who never fronted that expense directly. This supersedes the pairwise output of D-017 and D-028; the snapshot rule of D-028 stands.
