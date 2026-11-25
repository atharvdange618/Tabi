# Plan a trip with Tabi MCP

For local development, run the Tabi client and server against the Clerk development instance and a dev database. Register the exact MCP resource URL in Clerk. Set `MCP_ENABLED=true` and `MCP_RESOURCE_URL=http://localhost:8000/mcp` for the local server, then connect Codex CLI.

```sh
codex mcp add tabi --url http://localhost:8000/mcp
codex mcp login tabi
```

Sign in to Tabi with the same account when reviewing a proposal. The [account-linking spike](superpowers/plans/2026-11-25-tabi-mcp-auth-spike.md) records the Codex CLI version and tested Clerk setup. Research requires a client with web access. Account linking and full itinerary research need a live check in each client before claiming support there.

1. Give the agent the departure location, destination and trip dates. You can leave the traveler count and group budget undecided. Confirm the group total if you start with a per-person budget.
2. Ask for a researched itinerary. The agent checks stays, transport and attractions for those dates. It uses official venue and operator sources for hours, booking rules and closures where possible. If the main attraction is closed, choose different dates or an alternative before approving.
3. Review the route, stops, group cost estimates and booking actions. Availability checks show their status and check time when available. If the client has no web access or the source withholds live inventory, the agent should mark affected checks unverified and give you a next action. If the known costs exceed the budget, decide what to change before approving. Unknown prices stay out of the known subtotal until checked.
4. Open the link from `prepare_trip_change` and review the exact plan in Tabi. Approve it and tell the agent to save. The agent calls `create_trip` and returns a link to the private trip. Ask for an empty trip explicitly if you just want the dates and destination.

Open **Trip research** in **Overview** to see the approved plan and booking checks. The cost estimate is under **Budget**. The check time tells you when the agent consulted the source. Check again before booking.

### Pilot checks

- Use a development account and a trip close to a holiday. Ask for two stay links when live inventory is unavailable. Compare the research, timing, cost estimate and booking actions on the review page against the saved trip after approval.
- Ask for a trip centered on an attraction with a known seasonal closure. The agent should cite the closure window and offer alternatives before sending an approval link.
- Ask the same questions from each supported client. Record the client version, whether it can research, and what it reported when live availability was unavailable.
