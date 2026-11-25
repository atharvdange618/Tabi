import { z } from "zod";
import { LIMITS } from "../constants.ts";
import { createActivitySchema, tripBaseSchema } from "./index.ts";

const calendarDate = z.iso.date().describe("Calendar date in YYYY-MM-DD format");
const location = z.string().trim().min(1).max(200);
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const sourceUrl = z.url({ protocol: /^https?$/, normalize: true }).max(2000);
const costPaise = z.number().int().nonnegative().max(100_000_000_000);

const bookingCheck = z.strictObject({
  label: location,
  status: z.enum(["available", "unavailable", "unverified", "closed", "required"]),
  sourceUrl: sourceUrl.optional(),
  checkedAt: z.iso.datetime({ offset: true }).optional(),
  from: calendarDate.optional(),
  through: calendarDate.optional(),
  deadline: calendarDate.optional(),
  action: z.string().trim().min(1).max(300),
}).superRefine((check, context) => {
  if (check.status !== "unverified" && (!check.sourceUrl || !check.checkedAt)) {
    context.addIssue({ code: "custom", message: "Verified checks need a source URL and check time." });
  }
  const dateSpecific = ["closed", "available", "unavailable"].includes(check.status);
  if ((dateSpecific || check.from || check.through) &&
      (!check.from || !check.through || check.through < check.from)) {
    context.addIssue({ code: "custom", message: "Supply the ordered dates covered by the check." });
  }
  if (check.deadline && !check.sourceUrl) {
    context.addIssue({ code: "custom", message: "Booking deadlines need a source URL." });
  }
});

const itineraryStop = z.strictObject({
  title: createActivitySchema.shape.title.trim().min(1),
  type: createActivitySchema.shape.type,
  location,
  notes: createActivitySchema.shape.notes,
  startTime: clockTime.optional(),
  endTime: clockTime.optional(),
  costPaise: costPaise.nullable().describe("Group estimate in INR paise. Use null for unknown and 0 only when free or already counted in another slot."),
  hours: z.strictObject({ opens: clockTime, closes: clockTime, sourceUrl }).optional(),
  travel: z.strictObject({
    mode: z.string().trim().min(1).max(80),
    minutes: z.number().int().positive().max(1440).nullable(),
    leg: z.enum(["outbound", "local", "return"]),
    sourceUrl: sourceUrl.optional(),
  }).optional(),
  checks: z.array(bookingCheck).max(8).optional(),
});

const itinerarySchema = z.array(z.strictObject({
  date: calendarDate,
  stops: z.array(itineraryStop).min(1).max(LIMITS.ACTIVITIES_PER_DAY),
})).min(1).max(LIMITS.TRIP_MAX_DAYS);

type Itinerary = z.infer<typeof itinerarySchema>;
export type SavedItinerary = Array<{
  date: string;
  stops: Array<Itinerary[number]["stops"][number] & { activityId: string }>;
}>;

function minutes(time: string) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

export function estimateItinerary(itinerary: Itinerary, budget?: number | null) {
  const missing: { title: string; date: string }[] = [];
  const daily = itinerary.map(({ date, stops }) => {
    let knownPaise = 0;
    for (const { title, costPaise } of stops) {
      if (costPaise === null) missing.push({ title, date });
      else knownPaise += costPaise;
    }
    return { date, knownPaise };
  });
  const knownPaise = daily.reduce((sum, day) => sum + day.knownPaise, 0);
  return {
    daily,
    knownPaise,
    missing,
    shortfallPaise: budget == null ? null : Math.max(0, knownPaise - Math.round(budget * 100)),
  };
}

export const tripProposalSchema = z.strictObject({
  title: tripBaseSchema.shape.title.trim().min(1),
  departureLocation: location,
  destination: location,
  startDate: calendarDate,
  endDate: calendarDate,
  travelerCount: tripBaseSchema.shape.travelerCount.unwrap().nullable().optional(),
  totalBudget: tripBaseSchema.shape.initialBudget.unwrap().nullable().optional()
    .describe("Total group budget in INR"),
  itinerary: itinerarySchema.optional()
    .describe("Ordered daily itinerary. Omit only when the traveler asks to create an empty trip."),
}).superRefine(({ startDate, endDate, itinerary }, context) => {
  const days = (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 + 1;
  const message = days < 1
    ? "End date must be on or after the start date"
    : days > LIMITS.TRIP_MAX_DAYS
      ? `Trip duration cannot exceed ${LIMITS.TRIP_MAX_DAYS} days`
      : null;
  if (message) {
    context.addIssue({ code: "custom", message, path: ["endDate"] });
  }
  if (!itinerary || message || !Number.isFinite(days)) return;

  const issue = (message: string, path: (string | number)[]) => {
    context.addIssue({ code: "custom", message, path: ["itinerary", ...path] });
  };
  if (itinerary.length !== days) {
    issue("Include one itinerary day for every trip date.", []);
  }
  for (const [dayIndex, day] of itinerary.entries()) {
    const expectedDate = new Date(Date.parse(startDate) + dayIndex * 86_400_000).toISOString().slice(0, 10);
    if (day.date !== expectedDate) {
      issue("Itinerary dates must follow the trip calendar in order.", [dayIndex, "date"]);
    }
    let previousEnd = "";
    for (const [stopIndex, stop] of day.stops.entries()) {
      const { startTime, endTime, travel, hours } = stop;
      const path = [dayIndex, "stops", stopIndex];
      if (Boolean(startTime) !== Boolean(endTime) ||
          (!startTime && stop.type !== "accommodation")) {
        issue("Supply start and end times for each scheduled stop.", path);
      }
      if ((stop.type === "transport") !== Boolean(travel)) {
        issue("Transport slots require travel details, including an explicit unknown duration when needed.", path);
      }
      if (startTime && endTime) {
        if (endTime <= startTime || startTime < previousEnd) {
          issue("Timed stops must have positive duration and follow one another without overlap.", path);
        }
        if (travel?.minutes != null && travel.minutes > minutes(endTime) - minutes(startTime)) {
          issue("Travel duration exceeds the time reserved for this leg.", path);
        }
        if (hours && (startTime < hours.opens || endTime > hours.closes || hours.closes <= hours.opens)) {
          issue("This stop falls outside its known opening hours.", path);
        }
        previousEnd = endTime;
      }
      for (const check of stop.checks ?? []) {
        if (check.status === "closed" && check.from && check.through &&
            check.from <= day.date && day.date <= check.through) {
          issue(`${stop.title} is closed from ${check.from} through ${check.through}. ${check.action} ${check.sourceUrl ?? ""}`, path);
        }
      }
    }
  }
  const firstTimed = itinerary[0]?.stops.find((stop) => stop.startTime);
  const lastTimed = itinerary.at(-1)?.stops.findLast((stop) => stop.startTime);
  if (firstTimed?.travel?.leg !== "outbound" || lastTimed?.travel?.leg !== "return") {
    issue("Start and end the timed itinerary with the outbound and return legs.", []);
  }
});

export const tripProposalIdSchema = z.string().regex(/^[a-f0-9]{24}$/i);

export type TripProposalPayload = z.infer<typeof tripProposalSchema>;

export interface TripProposalReview {
  preview: TripProposalPayload & {
    travelerCount: number | null;
    totalBudget: number | null;
    isPublic: false;
    estimate?: ReturnType<typeof estimateItinerary>;
  };
  status: "pending" | "approved" | "applied";
  expiresAt: string;
  tripId?: string;
}
