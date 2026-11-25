import mongoose from "mongoose";
import {
  estimateItinerary,
  type TripProposalPayload,
  type TripProposalReview,
} from "../../../shared/validations/mcp.ts";
import { ConflictError, NotFoundError } from "../lib/errors.ts";
import { TripChangeProposal, type TripChangeProposalDocument } from "../models/TripChangeProposal.ts";
import { createTrip } from "./trip.service.ts";

const approvalWindowMs = 30 * 60 * 1000;

export async function prepareTripChange(userId: string, payload: TripProposalPayload) {
  const expiresAt = new Date(Date.now() + approvalWindowMs);
  const proposal = await TripChangeProposal.create({
    userId, payload, expiresAt, purgeAt: expiresAt,
  });
  return { proposalId: proposal._id.toString(), ...toReview(proposal) };
}

function toReview(proposal: TripChangeProposalDocument): TripProposalReview {
  const tripId = proposal.tripId?.toString();
  if (!tripId && proposal.expiresAt.getTime() <= Date.now()) {
    throw new ConflictError("Trip proposal expired. Prepare a new proposal.");
  }
  const { title, departureLocation, destination, startDate, endDate, travelerCount, totalBudget, itinerary } = proposal.payload;
  let status: TripProposalReview["status"] = "pending";
  if (tripId) {
    status = "applied";
  } else if (proposal.approvedAt) {
    status = "approved";
  }
  return {
    preview: {
      title, departureLocation, destination, startDate, endDate,
      travelerCount: travelerCount ?? null,
      totalBudget: totalBudget ?? null,
      ...(itinerary && { itinerary, estimate: estimateItinerary(itinerary, totalBudget) }),
      isPublic: false,
    },
    status,
    expiresAt: proposal.expiresAt.toISOString(),
    tripId,
  };
}

export async function getTripChange(userId: string, proposalId: string) {
  const proposal = await TripChangeProposal.findOne({ _id: proposalId, userId }).lean();
  if (!proposal) {
    throw new NotFoundError("Trip proposal not found");
  }
  return toReview(proposal);
}

export async function approveTripChange(userId: string, proposalId: string) {
  const now = new Date();
  await TripChangeProposal.updateOne(
    { _id: proposalId, userId, expiresAt: { $gt: now }, approvedAt: { $exists: false } },
    { $set: { approvedAt: now } },
  );
  return getTripChange(userId, proposalId);
}

export async function applyTripChange(userId: string, proposalId: string) {
  return mongoose.connection.transaction(async (session) => {
    const proposal = await TripChangeProposal.findOne({ _id: proposalId, userId }).session(session);
    if (!proposal) {
      throw new NotFoundError("Trip proposal not found");
    }
    if (proposal.tripId) {
      return proposal.tripId.toString();
    }
    if (proposal.expiresAt.getTime() <= Date.now()) {
      throw new ConflictError("Trip proposal expired. Prepare a new proposal.");
    }
    if (!proposal.approvedAt) {
      throw new ConflictError("Approve this proposal in Tabi first.");
    }

    const { title, departureLocation, destination, startDate, endDate, travelerCount, totalBudget, itinerary } = proposal.payload;
    const trip = await createTrip(userId, {
      title,
      destination,
      startDate,
      endDate,
      travelerCount: travelerCount ?? undefined,
      initialBudget: totalBudget ?? undefined,
    }, {
      session,
      planning: { departureLocation, travelerCountUndecided: travelerCount == null },
      itinerary,
    });
    proposal.tripId = trip._id;
    proposal.purgeAt = undefined;
    await proposal.save({ session });
    return trip._id.toString();
  });
}
