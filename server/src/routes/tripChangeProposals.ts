import { getAuth } from "@clerk/express";
import { Router } from "express";
import { z } from "zod";
import { tripProposalIdSchema } from "../../../shared/validations/mcp.ts";
import { env } from "../lib/env.ts";
import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "../lib/errors.ts";
import { findDbUser } from "../middleware/auth.ts";
import { approveTripChange, getTripChange } from "../services/trip-change-proposal.service.ts";

const router = Router();
const approvalBody = z.strictObject({
  confirmDelete: z.literal(true).optional(),
});

async function readReview(
  clerkId: string | null | undefined,
  id: unknown,
  approve: boolean,
  confirmDelete?: boolean,
) {
  if (!clerkId) {
    throw new UnauthorizedError("Sign in to Tabi to review the proposal.");
  }
  const proposalId = tripProposalIdSchema.safeParse(id);
  if (!proposalId.success) {
    throw new NotFoundError("Trip proposal not found");
  }
  const user = await findDbUser(clerkId).select("_id").lean();
  if (!user) {
    throw new NotFoundError("Trip proposal not found");
  }
  return approve
    ? approveTripChange(user._id.toString(), proposalId.data, confirmDelete)
    : getTripChange(user._id.toString(), proposalId.data);
}

router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

router.get("/:id", async (req, res) => {
  const { userId } = getAuth(req, { acceptsToken: "session_token" });
  res.json({ data: await readReview(userId, req.params.id, false) });
});

router.post("/:id/approve", async (req, res) => {
  const origin = req.get("Origin");
  if (origin && origin !== new URL(env.CLIENT_URL).origin) {
    throw new ForbiddenError("Approve the trip proposal from Tabi.");
  }
  const { userId } = getAuth(req, { acceptsToken: "session_token" });
  const parsedBody = approvalBody.safeParse(req.body ?? {});
  if (!parsedBody.success) {
    throw new ValidationError("Approval cannot change the proposal.");
  }
  res.json({ data: await readReview(userId, req.params.id, true, parsedBody.data.confirmDelete) });
});

export default router;
