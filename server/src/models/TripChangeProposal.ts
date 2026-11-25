import mongoose, { Schema, type InferSchemaType } from "mongoose";
import type { TripProposalPayload } from "../../../shared/validations/mcp.ts";

const payloadSchema = new Schema<TripProposalPayload>({
  title: { type: String, required: true },
  departureLocation: { type: String, required: true },
  destination: { type: String, required: true },
  startDate: { type: String, required: true },
  endDate: { type: String, required: true },
  travelerCount: { type: Number },
  totalBudget: { type: Number },
  itinerary: { type: Schema.Types.Mixed },
}, { _id: false });

const proposalSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  payload: { type: payloadSchema, required: true, immutable: true },
  expiresAt: { type: Date, required: true },
  purgeAt: { type: Date },
  approvedAt: { type: Date },
  tripId: { type: Schema.Types.ObjectId, ref: "Trip" },
});

// Unapplied drafts expire. Applied proposals keep their receipt for retries.
proposalSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const TripChangeProposal = mongoose.model("TripChangeProposal", proposalSchema);
export type TripChangeProposalDocument = InferSchemaType<typeof proposalSchema>;
