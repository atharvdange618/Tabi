import mongoose, { Schema, type InferSchemaType } from "mongoose";

const proposalSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  action: { type: String, enum: ["create", "update", "delete"], default: "create", required: true },
  targetTripId: { type: Schema.Types.ObjectId, ref: "Trip" },
  payload: { type: Schema.Types.Mixed, required: true, immutable: true },
  previewSnapshot: { type: Schema.Types.Mixed, immutable: true },
  expiresAt: { type: Date, required: true },
  purgeAt: { type: Date },
  approvedAt: { type: Date },
  appliedAt: { type: Date },
  tripId: { type: Schema.Types.ObjectId, ref: "Trip" },
});

// Unapplied drafts expire. Applied proposals keep their receipt for retries.
proposalSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const TripChangeProposal = mongoose.model("TripChangeProposal", proposalSchema);
export type TripChangeProposalDocument = InferSchemaType<typeof proposalSchema>;
