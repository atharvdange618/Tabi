import { z } from "zod";
import { LIMITS } from "../constants.ts";
import { tripBaseSchema } from "./index.ts";

const calendarDate = z.iso.date().describe("Calendar date in YYYY-MM-DD format");
const location = z.string().trim().min(1).max(200);

export const tripProposalSchema = z.strictObject({
  title: tripBaseSchema.shape.title.trim().min(1),
  departureLocation: location,
  destination: location,
  startDate: calendarDate,
  endDate: calendarDate,
  travelerCount: tripBaseSchema.shape.travelerCount.unwrap().nullable().optional(),
  totalBudget: tripBaseSchema.shape.initialBudget.unwrap().nullable().optional()
    .describe("Total group budget in INR"),
}).superRefine(({ startDate, endDate }, context) => {
  const days = (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 + 1;
  const message = days < 1
    ? "End date must be on or after the start date"
    : days > LIMITS.TRIP_MAX_DAYS
      ? `Trip duration cannot exceed ${LIMITS.TRIP_MAX_DAYS} days`
      : null;
  if (message) {
    context.addIssue({ code: "custom", message, path: ["endDate"] });
  }
});

export const tripProposalIdSchema = z.string().regex(/^[a-f0-9]{24}$/i);

export type TripProposalPayload = z.infer<typeof tripProposalSchema>;

export interface TripProposalReview {
  preview: TripProposalPayload & {
    travelerCount: number | null;
    totalBudget: number | null;
    isPublic: false;
  };
  status: "pending" | "approved" | "applied";
  expiresAt: string;
  tripId?: string;
}
