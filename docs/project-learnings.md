# Project Learnings

> Last updated: 2026-12-02.

## The Permission System Pays Off Later

Building the full middleware stack: `requireAuthentication` → `resolveDbUser` → `requireMembership` → `requireRole` before building any feature felt like over-engineering at first. It wasn't. Every feature added after that expenses, files, checklists, reservations inherited the permission model for free. Adding a new protected route is two lines: apply `requireMembership`, optionally apply `requireRole(['owner', 'editor'])`. There was never a moment of "oh, we need to add auth to this" because it was already there.

The lesson: invest in cross-cutting infrastructure early. It's not premature optimization. It's laying a floor everyone else builds on top of.

---

## Shared Schemas Are Worth the Setup Cost

Putting Zod schemas in a `shared/` directory that both the client and server import felt like extra setup at the start. But the moment a schema changed say, adding a `travelerCount` field to the create trip payload it was one change in one file and both layers updated simultaneously. No "I updated the server validation but forgot the client" bugs. No divergence.

The pattern: one `shared/validations/index.ts` file exported via the `shared` workspace package (`"name": "shared"` in `shared/package.json`). The Next.js client imports it as a package (`from "shared/validations"`), and Express uses a relative import (`../../../shared/validations/index.ts`). It works with the Next.js build and the `tsc` build without extra bundling config.

---

## The Dual-Path Invite System Was More Complex Than Expected

The invite flow started simple: send email, user clicks link, they join. Then the edge cases appeared. What if the email belongs to someone who already has an account? What if it doesn't? What if the token expires? What if the same person is invited twice?

The solution `pendinginvites` for unknown emails, `tripmember status: "pending"` for existing users was the right one, but it took two iterations to land on. The first approach (only `pendinginvites` for everyone) created orphaned pending-invite records for existing users and made the accept flow awkward. The second approach (check for existing user on invite, route accordingly) is cleaner but requires more up-front work.

The learning: model your edge cases before writing a single line of the happy path.

---

## Node 24 Kept the Runtime Boring

An early version of this note said the server ran on Bun. It doesn't. The production process is `dist/server/index.js` under PM2 on Node 24, and the local stack uses the same `node:24-slim` image inside Compose.

That change removed a class of uncertainty. Express, Mongoose, Multer, Clerk and the MCP SDK are tested against Node first. The build is plain `tsc`, the start command is plain `node`, and PM2 does not need a special interpreter. Bun's Node compatibility was good, but it was one more moving part in a system that already had Mongo transactions, OAuth and webhooks.

The lesson is not that Bun is bad. It's that the runtime should be the least interesting choice in the stack.

---

## 403 vs 404: Knowing What Your Middleware Actually Returns

The authorization middleware returns **403** for non-members, not 404. A 404 is only produced for a genuinely invalid MongoDB ObjectId via the CastError catch path a separate concern entirely.

This matters for client-side error handling: a 403 means "you don't have access", a 404 means "invalid ID". The client can and should differentiate these. Assuming both collapse to 404 would lead to misleading error states for the user.

---

## MongoDB's Lack of Foreign Keys Is Fine, Until It Isn't

For most of this project, not having foreign key constraints didn't matter. All writes go through a single Express API, so there's no risk of a rogue process writing invalid references. The service layer enforces referential integrity manually.

Where it became real work: cascade deletes. When a trip is deleted, thirteen trip-scoped collections, the checklist items and the trip itself need to be cleaned up. In PostgreSQL, `ON DELETE CASCADE` on the foreign keys handles this. In MongoDB, you write a `deleteTripCascade` service function that deletes from each collection in sequence, inside a transaction, and you test that it actually runs. That's the honest trade-off with MongoDB's document model at this scale.

The transaction is what makes it safe. Without one, a failure halfway through leaves a trip with some children gone and the trip still visible. With one, the delete either commits or disappears. The cost is that the dev database must be a replica set, not a standalone `mongod`.

---

## Next.js App Router Needs `'use client'` More Than Expected

Several libraries that seemed "compatible" with the App Router turned out to need `'use client'` wrappers because they access browser APIs internally. Recharts (`useEffect` for responsive containers), react-day-picker (event listeners), and a few shadcn components needed wrapper files before they could be used in Server Components or server-rendered layouts.

The pattern used: `'use client'` is added directly at the top of each feature component that needs it `BudgetTab.tsx`, `ItineraryTab.tsx`, `ReservationsTab.tsx`, etc. There is no centralized `client-wrappers/` directory; the boundary is declared at the component level where it's actually needed.

---

## A Transaction Session Is Not a Connection Pool

The first version of the cascade helpers used `Promise.all` to run the deletes together. It seemed harmless: they share a session, so they must be serialized anyway. They are not. The driver rejects parallel operations on one session, and the failure is intermittent enough to look like a flaky test.

The fix was to await each write in order. Reads that genuinely do not share a session can still run in parallel; writes inside a transaction cannot. This is the kind of constraint that belongs in a comment next to the code, because it looks like an easy optimization to undo.

---

## OAuth Consent Is Not the Same as Permission to Write

MCP made the trust boundary explicit. A valid token proves who the traveler is. It does not prove that the traveler approved a specific itinerary, a budget change, or a deletion.

The proposal table solved that. It stores the exact payload, a preview, an expiry and an approval timestamp. Applying re-reads the cost estimate and confirmed reservations, because the trip can change between approval and apply. A proposal that no longer matches is rejected, not applied with a warning.

The lesson: when an agent acts for a person, the approval has to cover the exact change, not the general ability to make changes. A scope like `trips:write` is too broad to mean anything.

---

## What Would Be Done Differently

**Real-time updates with WebSockets.** The current architecture is request-response plus 10-second polling. Multiple users editing the same trip see each other's changes on the next fetch or after a mutation invalidates the query cache. A small WebSocket or SSE channel would make collaboration feel immediate. This was deferred due to time, not complexity.

**A Claude Code pilot.** Codex Desktop and Codex CLI have been verified against the hosted endpoint, and OpenCode has been piloted locally. Claude Code still needs a pilot because discovery and consent differ by client. [MCP client checks](mcp.md#supported-clients-and-setup)

**Rate limiting on the invite and MCP routes.** The invite endpoint sends emails and creates records; MCP tool calls can trigger expensive research. Neither has rate limiting beyond Clerk's token checks. `express-rate-limit` on those routes would prevent abuse.

**Optimistic updates on more mutations.** Optimistic updates currently cover activity reordering and checklist toggling. Expense creation and file uploads would benefit too.
