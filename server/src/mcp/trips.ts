import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { tripProposalIdSchema, tripProposalSchema } from "../../../shared/validations/mcp.ts";
import { AppError, NotFoundError } from "../lib/errors.ts";
import logger from "../lib/logger.ts";
import { findDbUser } from "../middleware/auth.ts";
import { applyTripChange, prepareTripChange } from "../services/trip-change-proposal.service.ts";

export const tripCreationInstructions =
  "Before preparing a trip, use the conversation to find the destination, departure location and start and end calendar dates. " +
  "Ask for missing details together, including traveler count and total group budget in INR. Accept null for either undecided value. " +
  "If given a per-person budget, confirm the group total. Summarize the private proposal and link to its Tabi approval page. " +
  "Ask the user to return after approving, then call create_trip with that proposal ID. Report success only after the tool returns the trip link.";

export function registerTripTools(server: McpServer, clerkId: string, clientUrl: string) {
  async function run(operation: (userId: string) => Promise<Record<string, unknown>>) {
    try {
      const user = await findDbUser(clerkId).select("_id").lean();
      if (!user) {
        throw new NotFoundError("Open Tabi first to set up your account.");
      }
      const result = await operation(user._id.toString());
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error) {
      if (!(error instanceof AppError)) {
        logger.error("MCP trip change failed");
      }
      return {
        isError: true,
        content: [{
          type: "text" as const,
          text: error instanceof AppError ? error.message : "Unable to process the trip change.",
        }],
      };
    }
  }

  server.registerTool("prepare_trip_change", {
    description: `Prepare a private trip shell for approval in Tabi. ${tripCreationInstructions}`,
    inputSchema: tripProposalSchema,
    annotations: { destructiveHint: false, openWorldHint: false },
  }, (payload) => run(async (userId) => {
    const { proposalId, preview, expiresAt } = await prepareTripChange(userId, payload);
    return {
      proposalId, preview, expiresAt,
      approvalUrl: new URL(`/trip-changes/${proposalId}`, clientUrl).href,
    };
  }));

  server.registerTool("create_trip", {
    description: "Create a private trip using the exact proposal approved in Tabi. Retrying returns the same trip.",
    inputSchema: z.strictObject({ proposalId: tripProposalIdSchema }),
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ proposalId }) => run(async (userId) => {
    const tripId = await applyTripChange(userId, proposalId);
    return { tripId, url: new URL(`/trips/${tripId}`, clientUrl).href };
  }));
}
