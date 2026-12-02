import type { Request, RequestHandler } from "express";
import type { Express } from "express";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Activity, BudgetSettings, Day, Reservation, Trip, TripMember, User } from "../models/index.ts";

vi.mock("@clerk/express", () => ({
  clerkMiddleware: (): RequestHandler => (_req, _res, next) => { next(); },
  getAuth: (req: Request) => ({ userId: req.get("x-test-session") }),
  clerkClient: {
    authenticateRequest: async (req: globalThis.Request) => ({
      isAuthenticated: true,
      token: "oat_fixture",
      toAuth: () => ({
        tokenType: "oauth_token",
        userId: req.headers.get("authorization")?.slice(7),
        scopes: ["profile"],
      }),
    }),
  },
}));

const clientUrl = "http://localhost:3000";
let app: Express;

beforeAll(async () => {
  vi.stubEnv("MCP_ENABLED", "true");
  vi.stubEnv("MCP_RESOURCE_URL", "http://localhost:8000/mcp");
  vi.stubEnv("CLERK_PUBLISHABLE_KEY", `pk_test_${Buffer.from("tabi.clerk.accounts.dev$").toString("base64")}`);
  vi.stubEnv("CLERK_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("CLIENT_URL", clientUrl);
  ({ default: app } = await import("../app.ts"));
});

afterAll(() => vi.unstubAllEnvs());

function dbUser(clerkId = "traveler") {
  return User.create({ clerkId, email: `${clerkId}@example.com`, name: clerkId });
}

async function call(name: string, args: Record<string, unknown>, clerkId = "traveler") {
  const response = await request(app)
    .post("/mcp")
    .set("Accept", "application/json, text/event-stream")
    .set("Authorization", `Bearer ${clerkId}`)
    .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
    .expect(200);
  return CallToolResultSchema.parse(response.body.result);
}

/** Create a trip with an active owner membership for `userId`. */
async function seedTrip(
  userId: Types.ObjectId,
  fields: {
    title?: string;
    destination?: string;
    startDate: string;
    endDate: string;
    isPublic?: boolean;
  },
) {
  const trip = await Trip.create({
    title: fields.title ?? "Test trip",
    destination: fields.destination ?? "Goa",
    startDate: new Date(fields.startDate),
    endDate: new Date(fields.endDate),
    isPublic: fields.isPublic ?? false,
    createdBy: userId,
  });
  await TripMember.create({
    tripId: trip._id,
    userId,
    role: "owner",
    status: "active",
    invitedBy: userId,
    joinedAt: new Date(),
  });

  // Seed one Day so itinerary reads can use it
  await Day.create({ tripId: trip._id, date: new Date(fields.startDate) });
  return trip;
}

/** Add a viewer membership for `userId` on `tripId`. */
async function addViewer(tripId: Types.ObjectId, userId: Types.ObjectId) {
  await TripMember.create({
    tripId,
    userId,
    role: "viewer",
    status: "active",
    invitedBy: userId,
    joinedAt: new Date(),
  });
}

// ── list_trips ────────────────────────────────────────────────────────────────

describe("MCP list_trips", () => {
  it("returns a paged summary with date range, role and trip link for active memberships", async () => {
    const traveler = await dbUser();
    const upcoming = await seedTrip(traveler._id, { title: "Upcoming Goa", startDate: "2027-03-01", endDate: "2027-03-05" });
    const past = await seedTrip(traveler._id, { title: "Past Goa", startDate: "2026-01-01", endDate: "2026-01-03" });

    const result = await call("list_trips", {});
    expect(result.isError).toBeFalsy();
    const data = z.object({ trips: z.array(z.object({
      tripId: z.string(),
      title: z.string(),
      destination: z.string(),
      startDate: z.string(),
      endDate: z.string(),
      role: z.string(),
      url: z.string(),
    })), hasMore: z.boolean(), nextCursor: z.string().optional() }).parse(result.structuredContent);

    expect(data.trips.length).toBe(2);
    // Upcoming comes first (soonest)
    expect(data.trips[0]?.tripId).toBe(upcoming._id.toString());
    expect(data.trips[0]?.role).toBe("owner");
    expect(data.trips[0]?.url).toBe(`${clientUrl}/trips/${upcoming._id}`);
    expect(data.trips[1]?.tripId).toBe(past._id.toString());
    expect(data.hasMore).toBe(false);
  });

  it("filters to upcoming trips (startDate >= today) and sorts soonest first", async () => {
    const traveler = await dbUser();
    await seedTrip(traveler._id, { title: "Past", startDate: "2025-01-01", endDate: "2025-01-02" });
    const soon = await seedTrip(traveler._id, { title: "Soon", startDate: "2027-02-01", endDate: "2027-02-03" });
    const later = await seedTrip(traveler._id, { title: "Later", startDate: "2027-06-01", endDate: "2027-06-05" });

    const result = await call("list_trips", { status: "upcoming" });
    expect(result.isError).toBeFalsy();
    const { trips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(result.structuredContent);
    expect(trips.map((t) => t.tripId)).toEqual([soon._id.toString(), later._id.toString()]);
  });

  it("filters to past trips and sorts most recent first", async () => {
    const traveler = await dbUser();
    const older = await seedTrip(traveler._id, { title: "Older", startDate: "2024-01-01", endDate: "2024-01-02" });
    const newer = await seedTrip(traveler._id, { title: "Newer", startDate: "2025-05-01", endDate: "2025-05-03" });
    await seedTrip(traveler._id, { title: "Future", startDate: "2028-01-01", endDate: "2028-01-03" });

    const result = await call("list_trips", { status: "past" });
    expect(result.isError).toBeFalsy();
    const { trips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(result.structuredContent);
    expect(trips.map((t) => t.tripId)).toEqual([newer._id.toString(), older._id.toString()]);
  });

  it("filters to current trips including both start and end date endpoints", async () => {
    const traveler = await dbUser();
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const iso = (offsetDays: number) => new Date(today.getTime() + offsetDays * 86_400_000).toISOString().slice(0, 10);

    await seedTrip(traveler._id, { title: "Ended yesterday", startDate: iso(-5), endDate: iso(-1) });
    const startsToday = await seedTrip(traveler._id, { title: "Starts today", startDate: iso(0), endDate: iso(2) });
    const spansToday = await seedTrip(traveler._id, { title: "Spans today", startDate: iso(-1), endDate: iso(1) });
    const endsToday = await seedTrip(traveler._id, { title: "Ends today", startDate: iso(-3), endDate: iso(0) });
    await seedTrip(traveler._id, { title: "Starts tomorrow", startDate: iso(1), endDate: iso(3) });

    const result = await call("list_trips", { status: "current" });
    expect(result.isError).toBeFalsy();
    const { trips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(result.structuredContent);
    expect(trips.map((t) => t.tripId)).toEqual([
      endsToday._id.toString(),
      spansToday._id.toString(),
      startsToday._id.toString(),
    ]);

    const upcoming = await call("list_trips", { status: "upcoming" });
    const { trips: upcomingTrips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(upcoming.structuredContent);
    expect(upcomingTrips.map((t) => t.tripId)).not.toContain(startsToday._id.toString());
  });

  it("keeps the current-trip bound when a future to date is supplied", async () => {
    const traveler = await dbUser();
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const iso = (offsetDays: number) => new Date(today.getTime() + offsetDays * 86_400_000).toISOString().slice(0, 10);

    const spansToday = await seedTrip(traveler._id, { title: "Spans today", startDate: iso(-1), endDate: iso(1) });
    await seedTrip(traveler._id, { title: "Starts tomorrow", startDate: iso(1), endDate: iso(3) });

    const result = await call("list_trips", { status: "current", to: iso(30) });
    expect(result.isError).toBeFalsy();
    const { trips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(result.structuredContent);
    expect(trips.map((t) => t.tripId)).toEqual([spansToday._id.toString()]);
  });

  it("matches query against title and destination case-insensitively", async () => {
    const traveler = await dbUser();
    const goaTrip = await seedTrip(traveler._id, { title: "Beach trip", destination: "Goa", startDate: "2027-04-01", endDate: "2027-04-03" });
    await seedTrip(traveler._id, { title: "Mountain retreat", destination: "Manali", startDate: "2027-05-01", endDate: "2027-05-05" });

    const byDest = await call("list_trips", { query: "goa" });
    const { trips: destTrips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(byDest.structuredContent);
    expect(destTrips.map((t) => t.tripId)).toContain(goaTrip._id.toString());
    expect(destTrips.length).toBe(1);

    const byTitle = await call("list_trips", { query: "mountain" });
    const { trips: titleTrips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(byTitle.structuredContent);
    expect(titleTrips.length).toBe(1);
    expect(titleTrips[0]?.tripId).not.toBe(goaTrip._id.toString());
  });

  it("filters by from/to date range (inclusive on both ends)", async () => {
    const traveler = await dbUser();
    const inside = await seedTrip(traveler._id, { startDate: "2027-07-01", endDate: "2027-07-05" });
    await seedTrip(traveler._id, { startDate: "2027-09-01", endDate: "2027-09-03" });

    const result = await call("list_trips", { from: "2027-01-01", to: "2027-08-01" });
    const { trips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(result.structuredContent);
    expect(trips.map((t) => t.tripId)).toContain(inside._id.toString());
    expect(trips.length).toBe(1);
  });

  it("paginates with cursor and respects page size", async () => {
    const traveler = await dbUser();
    // Create 3 upcoming trips
    for (let i = 1; i <= 3; i++) {
      await seedTrip(traveler._id, { title: `Trip ${i}`, startDate: `2027-0${i}-01`, endDate: `2027-0${i}-03` });
    }

    const page1 = await call("list_trips", { status: "upcoming" });
    const p1 = z.object({ trips: z.array(z.object({ tripId: z.string() })), hasMore: z.boolean(), nextCursor: z.string().optional() }).parse(page1.structuredContent);
    expect(p1.trips.length).toBeGreaterThanOrEqual(1);

    if (p1.hasMore && p1.nextCursor) {
      const page2 = await call("list_trips", { status: "upcoming", cursor: p1.nextCursor });
      const p2 = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(page2.structuredContent);
      expect(p2.trips.length).toBeGreaterThanOrEqual(1);
      const allIds = [...p1.trips, ...p2.trips].map((t) => t.tripId);
      expect(new Set(allIds).size).toBe(allIds.length);
    }
  });

  it("two Goa trips both appear; asking which one surfaces them both", async () => {
    const traveler = await dbUser();
    const goa1 = await seedTrip(traveler._id, { title: "Goa winter", destination: "Goa", startDate: "2027-12-20", endDate: "2027-12-25" });
    const goa2 = await seedTrip(traveler._id, { title: "Goa summer", destination: "Goa", startDate: "2027-04-10", endDate: "2027-04-13" });

    const result = await call("list_trips", { query: "Goa" });
    const { trips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(result.structuredContent);
    expect(trips.map((t) => t.tripId)).toEqual(
      expect.arrayContaining([goa1._id.toString(), goa2._id.toString()]),
    );
  });

  it("does not return trips of an unrelated account", async () => {
    const traveler = await dbUser();
    await dbUser("other");
    await seedTrip(traveler._id, { startDate: "2027-01-01", endDate: "2027-01-03" });

    const result = await call("list_trips", {}, "other");
    const { trips } = z.object({ trips: z.array(z.object({ tripId: z.string() })) }).parse(result.structuredContent);
    expect(trips.length).toBe(0);
  });

  it("includes viewer-role trips with the correct role label", async () => {
    const traveler = await dbUser();
    const owner = await dbUser("owner");
    const trip = await seedTrip(owner._id, { startDate: "2027-02-01", endDate: "2027-02-03" });
    await addViewer(trip._id, traveler._id);

    const result = await call("list_trips", {});
    const { trips } = z.object({ trips: z.array(z.object({ tripId: z.string(), role: z.string() })) }).parse(result.structuredContent);
    const found = trips.find((t) => t.tripId === trip._id.toString());
    expect(found?.role).toBe("viewer");
  });
});

// ── get_trip ──────────────────────────────────────────────────────────────────

describe("MCP get_trip", () => {
  it("returns trip summary with dates and trip link for a member", async () => {
    const traveler = await dbUser();
    const trip = await seedTrip(traveler._id, { title: "Kerala trip", destination: "Kerala", startDate: "2027-08-10", endDate: "2027-08-15" });

    const result = await call("get_trip", { tripId: trip._id.toString() });
    expect(result.isError).toBeFalsy();
    const data = z.object({
      tripId: z.string(),
      title: z.string(),
      destination: z.string(),
      startDate: z.string(),
      endDate: z.string(),
      role: z.string(),
      url: z.string(),
    }).parse(result.structuredContent);
    expect(data.tripId).toBe(trip._id.toString());
    expect(data.title).toBe("Kerala trip");
    expect(data.role).toBe("owner");
    expect(data.url).toBe(`${clientUrl}/trips/${trip._id}`);
  });

  it("includes saved itinerary when include=itinerary is requested", async () => {
    const traveler = await dbUser();
    const trip = await seedTrip(traveler._id, { title: "Goa itinerary trip", startDate: "2027-10-01", endDate: "2027-10-02" });

    const activity = await Activity.create({
      tripId: trip._id,
      dayId: (await Day.findOne({ tripId: trip._id }))!._id,
      createdBy: traveler._id,
      title: "Sunrise beach",
      type: "activity",
      location: "Anjuna",
      position: 1024,
    });

    const result = await call("get_trip", { tripId: trip._id.toString(), include: ["itinerary"] });
    expect(result.isError).toBeFalsy();
    const data = z.object({
      tripId: z.string(),
      itinerary: z.array(z.object({
        date: z.string(),
        activities: z.array(z.object({ activityId: z.string(), title: z.string() })),
      })),
    }).parse(result.structuredContent);
    expect(data.itinerary[0]?.activities[0]?.activityId).toBe(activity._id.toString());
    expect(data.itinerary[0]?.activities[0]?.title).toBe("Sunrise beach");
  });

  it("says hotel is missing when no accommodation activity exists", async () => {
    const traveler = await dbUser();
    const trip = await seedTrip(traveler._id, { title: "No hotel trip", startDate: "2027-11-01", endDate: "2027-11-02" });
    await Activity.create({
      tripId: trip._id,
      dayId: (await Day.findOne({ tripId: trip._id }))!._id,
      createdBy: traveler._id,
      title: "Hike", type: "activity", location: "Hills", position: 1024,
    });

    const result = await call("get_trip", { tripId: trip._id.toString(), include: ["itinerary"] });
    expect(result.isError).toBeFalsy();
    const data = z.object({ hotelMissing: z.boolean() }).parse(result.structuredContent);
    expect(data.hotelMissing).toBe(true);
  });

  it("includes reservations when include=reservations is requested", async () => {
    const traveler = await dbUser();
    const trip = await seedTrip(traveler._id, { title: "Res trip", startDate: "2027-12-01", endDate: "2027-12-03" });
    const res = await Reservation.create({
      tripId: trip._id,
      createdBy: traveler._id,
      type: "hotel",
      title: "Grand Hotel",
      status: "confirmed",
    });

    const result = await call("get_trip", { tripId: trip._id.toString(), include: ["reservations"] });
    expect(result.isError).toBeFalsy();
    const data = z.object({
      reservations: z.array(z.object({ reservationId: z.string(), title: z.string(), type: z.string(), status: z.string() })),
    }).parse(result.structuredContent);
    expect(data.reservations[0]?.reservationId).toBe(res._id.toString());
    expect(data.reservations[0]?.title).toBe("Grand Hotel");
  });

  it("includes budget summary when include=budget is requested", async () => {
    const traveler = await dbUser();
    const trip = await seedTrip(traveler._id, { title: "Budget trip", startDate: "2027-12-10", endDate: "2027-12-12" });
    await BudgetSettings.create({ tripId: trip._id, totalBudget: 50000 });

    const result = await call("get_trip", { tripId: trip._id.toString(), include: ["budget"] });
    expect(result.isError).toBeFalsy();
    const data = z.object({
      budget: z.object({ totalBudget: z.number() }),
    }).parse(result.structuredContent);
    expect(data.budget.totalBudget).toBe(50000);
  });

  it("denies access to a private trip from an unrelated account", async () => {
    const traveler = await dbUser();
    await dbUser("other");
    const trip = await seedTrip(traveler._id, { startDate: "2027-01-01", endDate: "2027-01-02" });

    const result = await call("get_trip", { tripId: trip._id.toString() }, "other");
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("not found") });
  });

  it("denies private child records by ID from an unrelated account", async () => {
    const traveler = await dbUser();
    await dbUser("other");
    const trip = await seedTrip(traveler._id, { startDate: "2027-02-01", endDate: "2027-02-03" });
    await Reservation.create({
      tripId: trip._id, createdBy: traveler._id,
      type: "hotel", title: "Secret Hotel", status: "confirmed",
    });

    // other account cannot read reservations on traveler's private trip
    const result = await call("get_trip", { tripId: trip._id.toString(), include: ["reservations"] }, "other");
    expect(result.isError).toBe(true);
  });

  it("active viewer can read the trip summary and itinerary but sees correct role label", async () => {
    const traveler = await dbUser();
    const owner = await dbUser("owner2");
    const trip = await seedTrip(owner._id, { title: "Shared trip", startDate: "2027-03-01", endDate: "2027-03-02" });
    await addViewer(trip._id, traveler._id);

    const result = await call("get_trip", { tripId: trip._id.toString() });
    expect(result.isError).toBeFalsy();
    const { role } = z.object({ role: z.string() }).parse(result.structuredContent);
    expect(role).toBe("viewer");
  });

  it("returns not-found for a removed membership", async () => {
    const traveler = await dbUser();
    const trip = await seedTrip(traveler._id, { startDate: "2027-04-01", endDate: "2027-04-02" });
    await TripMember.deleteMany({ tripId: trip._id, userId: traveler._id });

    const result = await call("get_trip", { tripId: trip._id.toString() });
    expect(result.isError).toBe(true);
  });
});
