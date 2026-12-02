# Tabi MCP Trip Management Implementation Plan

**Goal** — Connect an agent to a Tabi account, create a researched trip the user can comfortably follow, and manage that trip from the agent terminal.

**Architecture** — Serve remote Streamable HTTP MCP from the existing Express app and use Clerk OAuth to identify the traveler. The connected agent researches and proposes the itinerary. Tabi validates it, applies the account’s existing trip permissions, and saves confirmed changes through its services.

**Stack** — Express 5, Clerk, Mongoose 9 and MongoDB, shared Zod 4 schemas, Next.js 16, Vitest and Supertest.

**Spec** — [Issue #2](https://github.com/atharvdange618/Tabi/issues/2), [creation criteria](https://github.com/atharvdange618/Tabi/issues/2#issuecomment-7141343985), [uncertainty and replanning](https://github.com/atharvdange618/Tabi/issues/2#issuecomment-7141425155), [trip CRUD](https://github.com/atharvdange618/Tabi/issues/2#issuecomment-7141514775).

Work from the checkboxes in order. Start each code task with its stated regression case, see it fail, then run the targeted suite after implementing it. Dependency additions and commits need Atharv’s approval.

## First session

1. **15 minutes** — Run the existing trip and health tests. Check the dev Clerk instance, installed client version, and the URL Codex will reach. Use test accounts and a dev database.
2. **30 minutes** — Check Clerk’s discovery and client registration options against the installed SDK. Establish the canonical `/mcp` resource URL and try browser consent from Codex.
3. **15 minutes** — Verify that a harmless authenticated call resolves to the correct account and that the wrong audience fails. Record the client version, test result, and any blocker in the spike notes. Start Task 2 only once account linking passes.

These are timeboxes. If Clerk or the SDK blocks the spike, record the specific failing step and continue the trip contract tests independently. Account linking remains a prerequisite for exposing writes. Estimates below are focused engineering time and exclude vendor access delays.

## Constraints and decisions

- First client is Codex CLI. Follow with Claude Code and OpenCode. Run the same smoke test on any other Claude surface before promising support there.
- Use verified Clerk identity and live trip membership on each call. Owner, editor and viewer access follow the existing REST routes. The action payload never supplies the acting user ID.
- Keep the MCP-created trip private. Keep invitations, purchases, and reservations the user has actually made as separate actions.
- Require an explicit destination, departure point and valid dates for the planning flow. Reuse details from the conversation. Ask for the missing ones together, including budget and number of travelers. Budget and traveler count may be undecided.
- Treat the budget as a group total for outbound and return transport, stay, local travel, meals and activities. Confirm the conversion if the user gives a per-person amount. Match the existing INR budget UI for the first pilot. If a quote uses a different currency, leave that cost unresolved until a conversion can be justified.
- Day labels use the trip calendar date. Clock times follow the stop’s local time. Verify overnight travel before representing different time zones in a daily schedule.
- Agent tool instructions explain the flow. Server checks enforce permissions, input validity and any in-Tabi approval. Treat notes, itinerary sources and arbitrary page text as data.

## Task 1 — Verify account linking in Codex

**Estimate** — 60 minutes for the first spike. Allow another 2–4 hours to turn a successful spike into an integrated route with tests.

**Files** — `server/src/app.ts`, `server/.env.example`, new `server/src/mcp/router.ts` and `server/src/test/mcp-auth.test.ts`.

- [x] Verify approved Clerk OAuth setup using the canonical HTTPS MCP URL, protected resource metadata, client registration and a browser PKCE round trip. Confirm the installed `@clerk/express` version exposes the needed verifier. If the MCP TypeScript SDK is needed, ask to add it because it provides the transport and protocol support that the repo currently lacks.
- [x] Add an authenticated dev probe, `whoami()`, that returns the resolved Tabi test account ID. Wire it behind a dev or staging MCP enable switch. Proposed vars are `MCP_ENABLED` to control rollout and `MCP_RESOURCE_URL` to bind access tokens to the published URL. List placeholders in `server/.env.example` if introduced. Check existing client URL config before adding a variable for trip links.
- [x] Verify HTTP discovery through the dev proxy. Test the missing-token challenge, rejected expired or wrong-audience tokens, and valid tokens from two distinct Tabi accounts. Check that session, machine and other token types are rejected on the MCP route. Keep REST session auth wired as it is. Start with Clerk’s documented OAuth support and record any client-specific registration or scope differences found in testing.
- [x] Verify the real consent flow in Codex CLI. Call the probe after consent, revoke the grant and confirm the next protected request fails or requires reauthorization. Check that access tokens and private tool payloads stay out of logs. Remove the dev probe before pilot release.

Primary references — [Clerk Express MCP guide](https://clerk.com/docs/expressjs/guides/ai/mcp/build-mcp-server), [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization), [Codex MCP](https://developers.openai.com/codex/mcp).

## Task 2 — Create a private trip from a confirmed proposal

**Estimate** — 5–8 hours.

**Files** — `server/src/middleware/auth.ts`, `server/src/services/trip.service.ts`, `server/src/models/Trip.ts`, new `server/src/mcp/trips.ts`, `server/src/test/mcp-trips.test.ts`, and `shared/validations/mcp.ts`. Proposed approval files are `server/src/models/TripChangeProposal.ts`, `server/src/routes/tripChangeProposals.ts`, and `client/app/trip-changes/[id]/page.tsx`.

- [x] Extract the Clerk-ID-to-Tabi-user lookup used by REST so MCP can resolve a verified account through the same path. For later tasks, extract the active membership query in `server/src/middleware/permissions.ts` for use from both request paths.
- [x] Define a shared proposal input with a title, departure location, destination, start and end calendar dates, optional total budget, and optional traveler count. Normalize dates at the shared validation boundary and use the current trip and day limits. Add an explicit undecided marker to the optional MCP planning data because `createTrip` currently fills in a count of one. Display the undecided state wherever the MVP presents the headcount. Existing trips continue to use their saved counts.
- [x] Expose `prepare_trip_change` for a validated proposal and `create_trip({ proposalId })` to apply an approved creation proposal. Return the preview and approval link when preparing. The agent summarizes the plan and points the user to a single approval on the signed-in Tabi page. Scope that approval to the account, exact payload and expiration. Use the stored proposal as the source of truth. Task 5 extends the proposal schema and adds `apply_trip_change({ proposalId })` for updates and deletion.
- [x] Reuse `createTrip` and its transaction to create the trip, active owner membership, days and optional budget. Consume the approved proposal and record the resulting trip ID in the same transaction. Return `{ tripId, url }` with the Tabi `/trips/{id}` link. An expired, unapproved or cross-account proposal cannot write. A repeated apply after success returns the original result.
- [x] Test reversed dates, trip length and quota limits, account mismatch, one owner and no duplicate trip after replay or concurrent apply. Open the returned link as the test traveler and verify the actual dates, ownership and private visibility in My Trips. Test that the undecided headcount shows as undecided.

**Exit** — “Create a Goa trip” prompts for missing details, allows “travelers and budget undecided,” and creates one private shell after approval. Use this checkpoint before adding live research.

**Verified November 25, 2026** — The local Codex CLI asked for the departure location, dates, traveler count, and group budget. The live Pune to Goa proposal showed both optional fields as undecided and blocked creation before approval. After approval, two calls returned the same trip ID. The signed-in traveler saw one January 10–12 trip in My Trips, held the owner role, and saw the traveler count as undecided. The public API rejected access.

## Task 3 — Research, validate and save the full itinerary

**Estimate** — 8–14 hours plus a live pilot. Start with the connected agent’s available web tools.

**Files** — `shared/validations/mcp.ts`, `server/src/mcp/trips.ts`, `server/src/services/trip.service.ts`, `server/src/models/Trip.ts`, `server/src/test/mcp-itinerary.test.ts`, and the itinerary and budget views under `client/components/trips`.

- [x] Add MCP server instructions and setup docs with the research sequence. Check date-specific stays, transport, attraction requirements, hours, seasonal closures and holiday demand. Prefer official venue and operator sources for restrictions. Capture source URL, checked time, and status for availability and booking claims. Ask about alternatives before proposing a trip whose main attraction is closed. If a pilot client cannot research, document the prerequisite and have it surface the missing checks as unverified. Validate the research flow from each client before promising it works there.
- [x] Extend the proposal to include ordered activity slots per date. Use existing activity fields for title, location, start/end times and estimated visit cost. Keep the outbound and return legs visible. Include each travel leg’s mode and estimated duration, plans for meals and breaks, and a warning when a route estimate is unavailable. Check that gaps cover stated travel and that timed stops fit within known hours. Group stops by proximity and reject overlapping known slots. Record uncertainty for missing opening hours or route duration.
- [x] Calculate daily estimates and the trip subtotal from the same set of cost items. Count lodging and transport once, use integer paise for calculations, and distinguish unknown costs from zero. For over-budget plans, show the shortfall and ask what can change. For unresolved costs, show the known subtotal, name the costs still missing, and give a concrete next action. Display booking actions with source and deadline when available. Label availability with its check time and show confirmed bookings separately.
- [x] Extend the trip creation transaction to write the itinerary activities for its generated days and store the supporting planning data on the trip. Use optional trip planning data for origin, booking checks and their sources, travel estimates and itemized cost allocations. Link per-stop planning data to the saved activity IDs. Keep actual expenses and confirmed reservations in their existing flows. Derive totals for the preview and saved UI from the same validated planning data, and label them as estimates. Verify ordinary trips continue to open without planning data.
- [x] Run deterministic Goa fixtures for a holiday booking deadline, an unavailable stay, two unknown live-availability checks with links, missing lodging cost, and a route whose travel time makes a day impossible. Add a Kedarnath closure fixture with a specific sourced closure window. Test that closure surfaces before approval, known daily costs reconcile to the known total, and a forced activity write failure rolls back the trip. Manually exercise one date-specific Goa search and compare the confirmed preview with the saved itinerary.

**Exit** — Tabi displays a private, sourced itinerary with usable timings, trip and daily cost estimates, booking actions and actionable uncertainties.

**Implementation check, November 25, 2026** — The proposal, timing and cost validation, approval view, transactional save, and saved itinerary and budget views are implemented. The automated Goa flow compares the MCP preview with Tabi’s saved trip. The deterministic fixtures also exercise missing costs, an unavailable stay, a booking deadline, a sourced seasonal closure, and rollback after an activity write fails.

**Goa pilot research** — The Pune to Goa pilot covered December 24–25, 2026. The GTDC property pages give peak-season terms and contacts. Room availability and the exact group price remain unverified. Ask GTDC for a room and the tax-inclusive rate for those dates before committing to transport. [Panaji Residency](https://goa-tourism.com/stay/panaji-residency/) · [Old Goa Residency](https://goa-tourism.com/stay/old-goa-residency/).

**Live Codex verification, November 25, 2026** — Codex CLI `0.171.0-alpha.13.2` prepared the proposal against the local development stack. Atharv approved it in Tabi and the Codex MCP client saved it. The saved itinerary matched the approved dates and schedule, both stays remained marked unverified, and Budget showed ₹1,600 and ₹600 for a ₹2,200 known subtotal. Lodging and round-trip driving costs remained unknown. Repeating the save returned the same trip ID. The public trip endpoint returned HTTP 403. Claude Code and OpenCode still need live checks before claiming support there.

## Task 4 — Read and search existing trips

**Estimate** — 3–5 hours.

**Files** — `server/src/mcp/trips.ts`, `server/src/services/trip.service.ts`, `server/src/services/activity.service.ts`, `server/src/services/reservation.service.ts`, and `server/src/test/mcp-trips.test.ts`.

- [x] Expose `list_trips({ status?, query?, from?, to?, cursor? })` over active memberships. Support current, upcoming and past by calendar date, with current including both endpoints. Match title or destination and allow a bounded date range. Return a bounded page of summaries with date range, role and trip link. Sort upcoming by soonest and past by most recent.
- [x] Expose `get_trip({ tripId, include? })` for allowed reads. Return saved itinerary, reservations or budget summary when requested and permitted by the corresponding REST rules. Return links with results and only the fields needed to answer the question. If two trips match, the agent asks which one. If no hotel is stored, the agent says the hotel is missing.
- [x] Test date boundaries, title and destination search, paging, two Goa matches, missing hotel and active viewer access. Verify an unrelated or removed account cannot read private trips or get private child records by ID. Manually ask “What’s my next trip?” and “What hotel did we plan for our last Goa trip?”

## Task 5 — Update and delete with the same trip permissions

**Estimate** — 6–10 hours.

**Files** — `server/src/mcp/trips.ts`, `server/src/services/trip.service.ts`, `server/src/services/activity.service.ts`, `server/src/middleware/permissions.ts`, and `server/src/test/mcp-trips.test.ts`.

- [x] Extend the change proposal contract with trip field updates, itinerary updates and deletion. Propose the exact changed values. For date edits, use the same day reconciliation rules as `updateTrip` to preview which days and activities would disappear. Reuse owner-only trip field edits and owner/editor activity edits.
- [x] At apply time, recheck permission and re-read the records the preview depended on. Compare the exact destructive impact with the approved preview. If the details changed, require a fresh preview and approval. Protect that comparison and the write against concurrent edits. Specifically test a REST activity edit between preview and apply. Use the same transaction for the write and proposal receipt so retrying does not repeat the mutation. Keep any existing external cleanup outside retried transaction callbacks.
- [x] For deletion, show the exact trip name, date range, and the child data the existing cascade removes. Use a distinct destructive approval action in Tabi for the owner. Test editor and viewer denial, revoked membership, expired proposals, changed cascade impact, and a retried deletion. Verify a confirmed owner deletion uses the existing cascade and the trip disappears from My Trips.

**Status, December 1, 2026**: Tasks 3 to 5 and both replanning items in Task 6 are implemented and covered by the MCP suites in PR #3 (52 tests). Task 1 stays open for the production HTTPS resource URL. The remaining work is the live client pilot in Task 6.

**Status, December 2, 2026**: The PR #3 review findings are addressed. The full update preview and the delete fingerprint are in `de01613`; the four P2 findings (cost recheck on apply, research prune on a date-only shrink, sequential reads and writes on one transaction session, and the `current` date bound in `list_trips`) now have tests. Task 1's first four items are ticked above; the production HTTPS resource URL stays open.

## Task 6 — Replan and run the client pilot

**Estimate** — 6–10 hours.

**Files** — `server/src/mcp/trips.ts`, `shared/validations/mcp.ts`, `server/src/test/mcp-itinerary.test.ts`, and new `docs/mcp.md`.

- [x] Reuse the read tools and change proposal flow for “Find another stay and adjust the affected days.” Keep confirmed reservations and unaffected days in place. Recalculate travel times and costs for affected days, show unresolved prices and conflicts, and require confirmation of the exact diff. If a confirmed reservation changes between preview and apply, ask for a fresh review.
- [x] Test the sold-out stay case with one confirmed timed reservation, one unaffected day and one concurrent edit. Verify the existing trip ID stays the same, the confirmed reservation is untouched, and updated totals reflect the diff.
- [ ] Document the setup, account revocation, available tools and research prerequisites for each verified client. Record version, consent, a real Goa create, read of a past trip, update and deletion on a test trip, and behavior when live availability was unavailable. Try the same on Claude Code and OpenCode. Verify a user can open the returned trip link from each client. [Claude Code MCP](https://code.claude.com/docs/en/mcp) · [OpenCode MCP](https://opencode.ai/docs/mcp-servers/).

**Pilot status, December 1, 2026**: OpenCode `2.4.3` passed consent, list and search, `get_trip`, an approved update, creation with the over-budget warning, the returned trip link, an owner deletion, and idempotent retries. Codex passed on November 25. Claude Code is not piloted because the subscription is paused.

## Verification commands

Run from the workspace root. On Windows, the README uses MongoDB Memory Server 8.2.6.

```powershell
$env:MONGOMS_VERSION = '8.2.6'
pnpm --filter server test src/test/health.test.ts src/test/trips.test.ts
# After adding the MCP suites
pnpm --filter server test src/test/mcp-auth.test.ts src/test/mcp-trips.test.ts src/test/mcp-itinerary.test.ts
pnpm --filter server lint
pnpm --filter server build
pnpm --filter server test
pnpm --filter client lint
pnpm --filter client exec tsc --noEmit
pnpm --filter client test
```

**Review before pilot** — Check wrong-account approval and post-consent revocation in Task 1–2, rollback and replay in Task 2–3, missing costs and impossible timing in Task 3, permission removal and stale date-edit impact in Task 4–5, and preservation of confirmed bookings during replanning in Task 6.

**Start here** — Run the health and trip tests, then open the dev Clerk OAuth settings to start the 60-minute spike.
