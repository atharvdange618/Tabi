import { describe, expect, it, vi } from "vitest";
import { estimateItinerary, tripProposalSchema } from "../../../shared/validations/mcp.ts";
import { Activity, BudgetSettings, Day, Reservation, Trip, TripMember, User } from "../models/index.ts";
import { TripChangeProposal } from "../models/TripChangeProposal.ts";
import { applyTripChange, approveTripChange, prepareTripChange } from "../services/trip-change-proposal.service.ts";

const sourceUrl = "https://travel.example.com/check";
const checkedAt = "2026-11-25T10:00:00Z";
const plan = {
  title: "Goa holiday",
  departureLocation: "Pune",
  destination: "Goa",
  startDate: "2026-12-24",
  endDate: "2026-12-25",
  totalBudget: 60,
  itinerary: [
    {
      date: "2026-12-24",
      stops: [
        {
          title: "Pune to Goa", type: "transport", location: "Goa",
          startTime: "06:00", endTime: "13:00", costPaise: 5001,
          travel: { mode: "Train", minutes: 420, leg: "outbound" },
          checks: [{
            label: "Holiday train", status: "available", sourceUrl, checkedAt,
            from: "2026-12-24", through: "2026-12-24",
            deadline: "2026-12-01", action: "Check fares and book before the holiday rush.",
          }],
        },
        {
          title: "Lunch", type: "food", location: "Goa",
          startTime: "13:30", endTime: "14:15", costPaise: 1202,
        },
        {
          title: "Stay in Panaji", type: "accommodation", location: "Panaji",
          costPaise: null,
          checks: [
            {
              label: "Stay A", status: "unavailable", sourceUrl, checkedAt,
              from: "2026-12-24", through: "2026-12-25", action: "Skip this stay.",
            },
            { label: "Stay B", status: "unverified", sourceUrl, checkedAt, action: "Check rooms for December 24." },
            {
              label: "Stay C", status: "unverified", sourceUrl: "https://hotel.example.com/", checkedAt,
              action: "Call to check room availability before buying tickets.",
            },
          ],
        },
      ],
    },
    {
      date: "2026-12-25",
      stops: [{
        title: "Goa to Pune", type: "transport", location: "Pune",
        startTime: "07:00", endTime: "14:00", costPaise: 0,
        travel: { mode: "Car", minutes: null, leg: "return" },
      }],
    },
  ],
};

describe("MCP researched itineraries", () => {
  it("rejects a route that cannot fit its slot", () => {
    const invalid = structuredClone(plan);
    invalid.itinerary[0]!.stops[0]!.travel!.minutes = 421;
    const result = tripProposalSchema.safeParse(invalid);
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      "Travel duration exceeds the time reserved for this leg.",
    );
  });

  it("rejects overlapping stops and stops outside their sourced opening hours", () => {
    const result = tripProposalSchema.safeParse({
      ...plan,
      itinerary: plan.itinerary.map((day, index) => index ? day : {
        ...day,
        stops: [...day.stops, {
          title: "Museum", type: "sightseeing", location: "Panaji",
          startTime: "14:00", endTime: "15:30", costPaise: 0,
          hours: { opens: "09:00", closes: "15:00", sourceUrl },
        }],
      }),
    });
    expect(result.error?.issues.map((issue) => issue.message)).toEqual(expect.arrayContaining([
      "Timed stops must have positive duration and follow one another without overlap.",
      "This stop falls outside its known opening hours.",
    ]));
  });

  it("surfaces a sourced Kedarnath closure before a proposal can be approved", () => {
    const result = tripProposalSchema.safeParse({
      ...plan, title: "Kedarnath temple", destination: "Kedarnath",
      itinerary: plan.itinerary.map((day, index) => index ? day : {
        ...day,
        stops: [...day.stops, {
          title: "Kedarnath temple", type: "sightseeing", location: "Kedarnath",
          startTime: "15:00", endTime: "16:00", costPaise: 0,
          checks: [{
            label: "Seasonal closure", status: "closed", sourceUrl, checkedAt,
            from: "2026-11-12", through: "2027-04-20", action: "Choose dates after reopening.",
          }],
        }],
      }),
    });
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      `Kedarnath temple is closed from 2026-11-12 through 2027-04-20. Choose dates after reopening. ${sourceUrl}`,
    );
  });

  it("preserves sourced checks, reconciles costs and links saved stops to activities", async () => {
    const user = await User.create({ clerkId: "goa-traveler", email: "goa@example.com", name: "Goa traveler" });
    const prepared = await prepareTripChange(user.id, tripProposalSchema.parse(plan));
    expect(prepared.preview.itinerary).toEqual(plan.itinerary);
    expect(prepared.preview.estimate).toMatchObject({
      knownPaise: 6203,
      shortfallPaise: 203,
      daily: [{ knownPaise: 6203 }, { knownPaise: 0 }],
      missing: [{ title: "Stay in Panaji", date: "2026-12-24" }],
    });
    await approveTripChange(user.id, prepared.proposalId);
    const tripId = await applyTripChange(user.id, prepared.proposalId);
    expect(await applyTripChange(user.id, prepared.proposalId)).toBe(tripId);
    const trip = await Trip.findById(tripId).lean();
    const activities = await Activity.find({ tripId }).lean();
    expect(activities).toHaveLength(4);
    expect(activities.find((activity) => activity.title === "Pune to Goa")?.estimatedCost).toBe(50.01);
    expect(activities.find((activity) => activity.title === "Stay in Panaji")?.estimatedCost).toBeUndefined();
    expect(trip?.planning?.itinerary?.[0]?.stops[2]).toMatchObject({
      ...plan.itinerary[0]!.stops[2],
      activityId: activities.find((activity) => activity.title === "Stay in Panaji")?._id.toString(),
    });
    const saved = trip?.planning?.itinerary;
    expect(saved).toBeDefined();
    expect(estimateItinerary(saved ?? [], trip?.planning?.approvedBudget)).toEqual(prepared.preview.estimate);
    expect(await Reservation.countDocuments({ tripId })).toBe(0);
  });

  it("rolls back activity and trip writes and allows the same approval to retry", async () => {
    const user = await User.create({ clerkId: "retry-traveler", email: "retry@example.com", name: "Retry traveler" });
    const { proposalId } = await prepareTripChange(user.id, tripProposalSchema.parse(plan));
    await approveTripChange(user.id, proposalId);
    const write = vi.spyOn(Activity, "insertMany").mockRejectedValueOnce(new Error("Activity write failed"));
    try {
      await expect(applyTripChange(user.id, proposalId)).rejects.toThrow("Activity write failed");
      for (const model of [Trip, Day, Activity, TripMember, BudgetSettings]) {
        expect(await model.collection.countDocuments()).toBe(0);
      }
      expect((await TripChangeProposal.findById(proposalId))?.tripId).toBeUndefined();
      expect(await applyTripChange(user.id, proposalId)).toMatch(/^[a-f0-9]{24}$/);
    } finally {
      write.mockRestore();
    }
  });

  it("replans a sold-out stay while keeping confirmed reservations, unaffected days, and recalculating totals", async () => {
    const user = await User.create({ clerkId: "replan-traveler", email: "replan@example.com", name: "Replan traveler" });
    const created = await prepareTripChange(user.id, tripProposalSchema.parse(plan));
    await approveTripChange(user.id, created.proposalId);
    const tripId = await applyTripChange(user.id, created.proposalId);
    const originalTrip = await Trip.findById(tripId).lean();

    const confirmedRes = await Reservation.create({
      tripId,
      createdBy: user._id,
      type: "activity",
      title: "Confirmed Spice Tour",
      datetime: new Date("2026-12-25T10:00:00Z"),
      status: "confirmed",
    });

    // Replan 2026-12-24 with an available stay costing 3000 paise, leaving 2026-12-25 untouched
    const replan = await prepareTripChange(user.id, {
      action: "update",
      tripId,
      itineraryUpdates: [
        {
          date: "2026-12-24",
          stops: [
            {
              title: "Pune to Goa",
              type: "transport",
              location: "Goa",
              startTime: "06:00",
              endTime: "13:00",
              costPaise: 5001,
              travel: { mode: "Train", minutes: 420, leg: "outbound" },
            },
            {
              title: "Lunch",
              type: "food",
              location: "Goa",
              startTime: "13:30",
              endTime: "14:15",
              costPaise: 1202,
            },
            {
              title: "Miramar Residency",
              type: "accommodation",
              location: "Miramar",
              costPaise: 3000,
              checks: [{
                label: "Miramar Residency",
                status: "available",
                sourceUrl,
                checkedAt,
                from: "2026-12-24",
                through: "2026-12-25",
                action: "Book room online.",
              }],
            },
          ],
        },
      ],
    });

    expect(replan.preview).toMatchObject({
      action: "update",
      tripId,
      confirmedReservations: [
        { reservationId: confirmedRes._id.toString(), title: "Confirmed Spice Tour", status: "confirmed" },
      ],
      estimate: {
        previousKnownPaise: 6203,
        knownPaise: 9203,
        deltaPaise: 3000,
        shortfallPaise: 3203,
        missing: [],
      },
    });

    await approveTripChange(user.id, replan.proposalId);

    // Concurrent change to confirmed reservation invalidates the replan proposal
    await Reservation.updateOne({ _id: confirmedRes._id }, { title: "Rescheduled Spice Tour" });
    await expect(applyTripChange(user.id, replan.proposalId)).rejects.toThrow(/changed/i);

    // Prepare fresh replan after reservation change, approve, and apply
    const freshReplan = await prepareTripChange(user.id, {
      action: "update",
      tripId,
      itineraryUpdates: [
        {
          date: "2026-12-24",
          stops: [
            {
              title: "Pune to Goa",
              type: "transport",
              location: "Goa",
              startTime: "06:00",
              endTime: "13:00",
              costPaise: 5001,
              travel: { mode: "Train", minutes: 420, leg: "outbound" },
            },
            {
              title: "Lunch",
              type: "food",
              location: "Goa",
              startTime: "13:30",
              endTime: "14:15",
              costPaise: 1202,
            },
            {
              title: "Miramar Residency",
              type: "accommodation",
              location: "Miramar",
              costPaise: 3000,
              checks: [{
                label: "Miramar Residency",
                status: "available",
                sourceUrl,
                checkedAt,
                from: "2026-12-24",
                through: "2026-12-25",
                action: "Book room online.",
              }],
            },
          ],
        },
      ],
    });
    await approveTripChange(user.id, freshReplan.proposalId);
    const appliedTripId = await applyTripChange(user.id, freshReplan.proposalId);

    expect(appliedTripId).toBe(tripId);
    const day2 = await Day.findOne({ tripId, date: new Date("2026-12-25") }).lean();
    const day2Acts = await Activity.find({ tripId, dayId: day2?._id }).lean();
    expect(day2Acts.map((a) => a.title)).toEqual(["Goa to Pune"]);
    const resAfter = await Reservation.findById(confirmedRes._id).lean();
    expect(resAfter?.title).toBe("Rescheduled Spice Tour");
    expect(resAfter?.status).toBe("confirmed");
    const day1 = await Day.findOne({ tripId, date: new Date("2026-12-24") }).lean();
    const day1Acts = await Activity.find({ tripId, dayId: day1?._id }).sort({ position: 1 }).lean();
    expect(day1Acts.find((a) => a.title === "Miramar Residency")?.estimatedCost).toBe(30);

    expect(await applyTripChange(user.id, freshReplan.proposalId)).toBe(tripId);
    const updatedTrip = await Trip.findById(tripId).lean();
    const saved = updatedTrip?.planning?.itinerary ?? [];
    expect(saved[0]?.stops.map(({ activityId }) => activityId)).toEqual(day1Acts.map(({ _id }) => _id.toString()));
    expect(saved[0]?.stops[2]).toMatchObject({
      title: "Miramar Residency",
      costPaise: 3000,
      checks: [{ label: "Miramar Residency", sourceUrl, status: "available", checkedAt }],
    });
    expect(saved[1]).toEqual(originalTrip?.planning?.itinerary?.[1]);
    expect(estimateItinerary(saved, updatedTrip?.planning?.approvedBudget)).toMatchObject({
      knownPaise: 9203,
      shortfallPaise: 3203,
      missing: [],
    });
  });
});
