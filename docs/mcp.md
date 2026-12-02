# Plan and manage trips with Tabi MCP

> Last updated: 2026-12-02.

The hosted server is live at `https://tabi.atharvdange.com/mcp`. Nothing to install: add that URL in your client and sign in with your Tabi account.

To run your own instance, set `MCP_ENABLED=true` and `MCP_RESOURCE_URL` to the exact endpoint you registered in Clerk. It must be a canonical `.../mcp` URL: HTTPS for a hosted server, or HTTP on loopback for local development. The publishable and secret keys must come from the same Clerk instance as the registered URL. The issuer is decoded from the publishable key, so a test pair and a live pair take the same code path. See [`architecture.md`](architecture.md#mcp-server) for the request path and [`database-design.md`](database-design.md#17-trip-change-proposals) for the proposal state.

On the VPS, nginx sends `POST /mcp` and `/.well-known/oauth-protected-resource/` straight to the Express port. The Next rewrite only covers `/api`, so both locations have to exist in the live vhost or the requests never reach the server.

## Supported clients and setup

### Codex Desktop and CLI (verified)

Add the hosted Tabi server and sign in with your Tabi account.

```sh
codex mcp add tabi --url https://tabi.atharvdange.com/mcp
codex mcp login tabi
```

For a local instance, use `http://localhost:8000/mcp` when adding the server. Open approval links in a browser signed in to the same Tabi account. To reconnect, run `codex mcp login tabi` again and choose that account in the browser.

**Hosted Codex Desktop check, 2 December 2026.** OAuth sign-in and reconnection worked. Codex researched a three-day itinerary with source links and marked room, rental, and entry prices or availability as unverified where needed. The approval page loaded in Tabi, the traveler approved the plan, and `create_trip` returned a private trip link. Codex found the trip with `list_trips` and read the itinerary, reservations, and budget with `get_trip`. The saved plan showed all 25 stops and their research in Tabi. Retrying `create_trip` returned the same trip.

**Server integration checks.** All 409 server tests passed. The MCP tests exercise all five tools, including approved updates and owner-only deletions against test trips. They check same-account approval, blocked access from unrelated accounts, reservation preservation on replan, stale proposal rejection, and safe retries. The production route test checks that review and approval require sign-in when MCP is enabled. [Read tests](../server/src/test/mcp-read.test.ts) · [Itinerary tests](../server/src/test/mcp-itinerary.test.ts) · [Update and deletion tests](../server/src/test/mcp-update-delete.test.ts) · [Production route test](../server/src/test/mcp-production.test.ts)

The earlier hosted Codex CLI check also verified OAuth PKCE, opaque access tokens, and grant revocation with Clerk Express `2.1.70` and MCP SDK `1.32.0`.

### OpenCode (verified)

Verified with OpenCode `2.4.3` against a local instance. The hosted URL uses the same discovery and consent flow:

1. Add `tabi` as a remote MCP server pointing to `https://tabi.atharvdange.com/mcp` in `opencode.json` ([OpenCode MCP docs](https://opencode.ai/docs/mcp-servers/)). Use `http://localhost:8000/mcp` for a local instance.
2. Run `opencode mcp auth tabi` and approve the consent page in the browser.
3. `opencode mcp list` should show `tabi connected`.

The pilot passed consent, trip reads and search, an approved itinerary update, a trip creation that showed the over-budget warning, opening the returned trip link, and an owner deletion with the cascade preview. Retrying an applied change returned the same trip instead of writing twice.

### Claude Code (unverified)

`claude mcp add --transport http tabi https://tabi.atharvdange.com/mcp`, then `claude mcp login tabi` from an interactive terminal. Use `http://localhost:8000/mcp` for a local instance. Not piloted yet. The login command exits when stdin is not a terminal, so run it from a real shell.

### Account revocation

Revoke the OAuth grant from your Clerk user profile or Clerk Dashboard. Subsequent MCP requests will fail with `401 invalid_token` until re-authorized.

## Available MCP tools

- `list_trips({ status?, query?, from?, to?, cursor? })`: list active-membership trips (`current`, `upcoming`, `past`, or `all`), search by title/destination, filter by date range, and paginate.
- `get_trip({ tripId, include? })`: fetch a trip summary and optionally `itinerary`, `reservations`, and `budget`.
- `prepare_trip_change(payload)`: prepare a private trip creation, a field/itinerary update (`action: "update"`), or an owner-only deletion (`action: "delete"`). Returns a preview and a Tabi approval URL.
- `create_trip({ proposalId })`: create a private trip from an approved creation proposal (idempotent on retry).
- `apply_trip_change({ proposalId })`: apply an approved update or deletion proposal (idempotent on retry; rejects if trip data or confirmed reservations changed after preview).

## Research prerequisites and planning flow

Research requires a client with web access. Account linking and full itinerary research need a live check in each client before claiming support there.

1. Give the agent the departure location, destination and trip dates. You can leave the traveler count and group budget undecided. Confirm the group total if you start with a per-person budget.
2. Ask for a researched itinerary. The agent checks stays, transport and attractions for those dates. It uses official venue and operator sources for hours, booking rules and closures where possible. If the main attraction is closed, choose different dates or an alternative before approving.
3. Review the route, stops, group cost estimates and booking actions. Availability checks show their status and check time when available. If the client has no web access or the source withholds live inventory, the agent should mark affected checks unverified and give you a next action. If the known costs exceed the budget, decide what to change before approving. Unknown prices stay out of the known subtotal until checked.
4. Open the link from `prepare_trip_change` and review the exact plan in Tabi. Approve it and tell the agent to save. The agent calls `create_trip` and returns a link to the private trip. Ask for an empty trip explicitly if you just want the dates and destination.

## Replanning a trip

To replan (for example, *"Find another stay and adjust the affected days"*):

1. The agent reads the trip with `get_trip({ tripId, include: ["itinerary", "reservations", "budget"] })`.
2. Confirmed reservations and unaffected days stay in place.
3. The agent proposes only the affected days via `prepare_trip_change({ action: "update", tripId, itineraryUpdates: [...] })`, showing recalculated costs, unresolved prices, and preserved confirmed reservations.
4. Approve the exact diff in Tabi and ask the agent to run `apply_trip_change`. If a confirmed reservation or affected activity changes before apply, Tabi rejects the stale proposal and asks for a fresh review.

Open **Trip research** in **Overview** to see the approved plan and booking checks. The cost estimate is under **Budget**. The check time tells you when the agent consulted the source. Check again before booking.

### Pilot checks

- Use a development account and a trip close to a holiday. Ask for two stay links when live inventory is unavailable. Compare the research, timing, cost estimate and booking actions on the review page against the saved trip after approval.
- Ask for a trip centered on an attraction with a known seasonal closure. The agent should cite the closure window and offer alternatives before sending an approval link.
- Replan an existing trip with a confirmed reservation and at least one unaffected day; verify the confirmed reservation and unaffected day remain untouched and totals reflect the diff.
- Ask the same questions from each supported client. Record the client version, whether it can research, and what it reported when live availability was unavailable.
