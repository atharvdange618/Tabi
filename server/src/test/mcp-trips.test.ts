import type { Request, RequestHandler } from "express";
import type { Express } from "express";
import { CallToolResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { LIMITS } from "../../../shared/constants.ts";
import { BudgetSettings, Day, Trip, TripMember, User } from "../models/index.ts";
import { TripChangeProposal } from "../models/TripChangeProposal.ts";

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
const plan = {
  title: "Goa trip",
  departureLocation: "Pune",
  destination: "Goa",
  startDate: "2027-01-10",
  endDate: "2027-01-12",
};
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

function user(clerkId = "traveler") {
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

function preview(id: string, clerkId = "traveler") {
  return request(app).get(`/api/v1/trip-changes/${id}`).set("x-test-session", clerkId);
}

function approve(id: string, clerkId = "traveler") {
  return request(app).post(`/api/v1/trip-changes/${id}/approve`).set("x-test-session", clerkId);
}

async function prepare(overrides: Record<string, unknown> = {}): Promise<string> {
  const result = await call("prepare_trip_change", { ...plan, ...overrides });
  const { proposalId, approvalUrl } = z.object({
    proposalId: z.string(), approvalUrl: z.url(),
  }).parse(result.structuredContent);
  expect(approvalUrl).toBe(`${clientUrl}/trip-changes/${proposalId}`);
  return proposalId;
}

describe("MCP trip creation", () => {
  it("advertises the inputs for creating, updating and deleting a trip", async () => {
    const response = await request(app)
      .post("/mcp")
      .set("Accept", "application/json, text/event-stream")
      .set("Authorization", "Bearer traveler")
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      .expect(200);

    const { tools } = ListToolsResultSchema.parse(response.body.result);
    const prepareTool = tools.find(({ name }) => name === "prepare_trip_change");
    expect(prepareTool?.inputSchema).toMatchObject({
      type: "object",
      properties: {
        action: { enum: ["update", "delete"] },
        title: { type: "string" },
        itinerary: { type: "array" },
        tripId: { type: "string" },
        fields: { type: "object" },
        itineraryUpdates: { type: "array" },
      },
    });
  });

  it("accepts a researched itinerary through MCP and returns the same preview to Tabi", async () => {
    const traveler = await user();
    const startDate = "2026-12-24";
    const endDate = "2026-12-25";
    const checkedAt = "2026-11-25T16:40:00Z";
    const itinerary = [
      {
        date: startDate,
        stops: [
          {
            title: "Outbound", location: "Goa", type: "transport", startTime: "06:00", endTime: "15:00",
            costPaise: null, travel: { mode: "Car", minutes: null, leg: "outbound" },
          },
          {
            title: "GTDC stay", location: "Goa", type: "accommodation", costPaise: null,
            checks: [
              {
                label: "Panaji Residency", status: "unverified", checkedAt, from: startDate, through: endDate,
                sourceUrl: "https://goa-tourism.com/stay/panaji-residency/",
                action: "Ask GTDC for a room and the total holiday rate for December 24–25.",
              },
              {
                label: "Old Goa Residency", status: "unverified", checkedAt, from: startDate, through: endDate,
                sourceUrl: "https://goa-tourism.com/stay/old-goa-residency/",
                action: "Check the alternative before committing to transport.",
              },
            ],
          },
        ],
      },
      {
        date: endDate,
        stops: [
          {
            title: "Breakfast", location: "Goa", type: "food", startTime: "08:00", endTime: "09:00", costPaise: 50000,
          },
          {
            title: "Return", location: "Pune", type: "transport", startTime: "10:00", endTime: "19:00",
            costPaise: null, travel: { mode: "Car", minutes: null, leg: "return" },
          },
        ],
      },
    ];
    const result = await call("prepare_trip_change", { ...plan, startDate, endDate, itinerary });
    const { proposalId } = z.object({ proposalId: z.string() }).parse(result.structuredContent);
    const review = await preview(proposalId).expect(200);
    expect(review.body.data.preview).toMatchObject({ itinerary, estimate: { knownPaise: 50000 } });
    expect(result.structuredContent?.preview).toEqual(review.body.data.preview);
    expect(await Trip.countDocuments({ createdBy: traveler._id })).toBe(0);
    await approve(proposalId).expect(200);
    const { tripId } = z.object({ tripId: z.string() }).parse((await call("create_trip", { proposalId })).structuredContent);
    const saved = await request(app).get(`/api/v1/trips/${tripId}`).set("x-test-session", "traveler").expect(200);
    expect(saved.body.data).toMatchObject({ isPublic: false, planning: { itinerary } });
  });
  it.each([
    { endDate: "2027-01-09" },
    { endDate: "2027-02-09" },
    { startDate: "2027-02-30", endDate: "2027-03-02" },
    { departureLocation: "  " },
    { isPublic: true },
  ])("rejects invalid proposal fields %o", async (fields) => {
    await user();
    expect(await call("prepare_trip_change", { ...plan, ...fields })).toMatchObject({ isError: true });
    expect(await Trip.countDocuments()).toBe(0);
  });

  it("requires same-account session approval and returns one private trip on concurrent apply and replay", async () => {
    const traveler = await user();
    await user("other");
    const proposalId = await prepare();

    const review = await preview(proposalId).expect(200);
    expect(review.body.data).toMatchObject({
      status: "pending", preview: { ...plan, travelerCount: null, totalBudget: null, isPublic: false },
    });
    await preview(proposalId, "other").expect(404);
    await approve(proposalId, "other").expect(404);
    await approve(proposalId).set("Origin", "https://other.example.com").expect(403);
    await request(app).post(`/api/v1/trip-changes/${proposalId}/approve`).expect(401);
    expect(await call("create_trip", { proposalId })).toMatchObject({ isError: true });
    expect(await Trip.countDocuments()).toBe(0);

    await approve(proposalId).send({ title: "Changed after review" }).expect(400);
    await approve(proposalId).expect(200);
    expect(await Trip.countDocuments()).toBe(0);
    expect(await call("create_trip", { proposalId }, "other")).toMatchObject({ isError: true });
    const [first, racing] = await Promise.all([
      call("create_trip", { proposalId }),
      call("create_trip", { proposalId }),
    ]);
    const result = z.object({ tripId: z.string(), url: z.url() }).parse(first.structuredContent);
    expect(result.url).toBe(`${clientUrl}/trips/${result.tripId}`);
    expect(racing.structuredContent).toEqual(result);
    await TripChangeProposal.updateOne({ _id: proposalId }, { expiresAt: new Date(0) });
    expect((await call("create_trip", { proposalId })).structuredContent).toEqual(result);

    expect(await Trip.countDocuments()).toBe(1);
    expect(await TripMember.countDocuments()).toBe(1);
    expect(await TripMember.exists({ tripId: result.tripId, userId: traveler._id, role: "owner", status: "active" })).toBeTruthy();
    expect(await Day.countDocuments({ tripId: result.tripId })).toBe(3);
    expect(await BudgetSettings.countDocuments()).toBe(0);
    const details = await request(app).get(`/api/v1/trips/${result.tripId}`).set("x-test-session", "traveler").expect(200);
    expect(details.body.data).toMatchObject({
      title: plan.title, isPublic: false, role: "owner",
      startDate: "2027-01-10T00:00:00.000Z", endDate: "2027-01-12T00:00:00.000Z",
      planning: { departureLocation: "Pune", travelerCountUndecided: true },
    });
    const mine = await request(app).get("/api/v1/trips").set("x-test-session", "traveler").expect(200);
    expect(mine.body.data).toMatchObject([{ _id: result.tripId, role: "owner", isPublic: false }]);
    await request(app).get(`/api/v1/trips/public/${result.tripId}`).expect(403);
  });

  it("enforces the owner quota across two distinct approved proposals and creates the optional budget", async () => {
    const traveler = await user();
    const first = await prepare({ travelerCount: 4, totalBudget: 18000 });
    const second = await prepare({ travelerCount: 4, totalBudget: 18000 });
    await approve(first).expect(200);
    await approve(second).expect(200);
    await TripMember.insertMany(Array.from({ length: LIMITS.TRIPS_PER_USER - 1 }, () => ({
      tripId: new Types.ObjectId(), userId: traveler._id, role: "owner", status: "active", invitedBy: traveler._id,
    })));

    const results = await Promise.all([first, second].map((proposalId) => call("create_trip", { proposalId })));
    expect(results.filter((result) => result.isError)).toHaveLength(1);
    expect(await Trip.countDocuments()).toBe(1);
    expect(await Trip.findOne().lean()).toMatchObject({ travelerCount: 4 });
    expect(await BudgetSettings.findOne().lean()).toMatchObject({ totalBudget: 18000 });
  });

  it("refuses expired proposals even when the traveler approved before expiration", async () => {
    await user();
    const proposalId = await prepare();
    await approve(proposalId).expect(200);
    await TripChangeProposal.updateOne({ _id: proposalId }, { expiresAt: new Date(0) });

    await preview(proposalId).expect(409);
    expect(await call("create_trip", { proposalId })).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("expired") }],
    });
    expect(await Trip.countDocuments()).toBe(0);
  });

  it("rolls back writes and keeps the proposal usable after a failure", async () => {
    await user();
    const proposalId = await prepare({ totalBudget: 18000 });
    await approve(proposalId).expect(200);

    const save = vi.spyOn(TripChangeProposal.prototype, "save").mockRejectedValueOnce(new Error("Fixture write failure"));
    try {
      expect(await call("create_trip", { proposalId })).toMatchObject({ isError: true });
    } finally {
      save.mockRestore();
    }
    expect(await Trip.countDocuments()).toBe(0);
    expect(await TripMember.countDocuments()).toBe(0);
    expect(await Day.countDocuments()).toBe(0);
    expect(await BudgetSettings.countDocuments()).toBe(0);
    expect((await TripChangeProposal.findById(proposalId))?.tripId).toBeUndefined();
    expect(await call("create_trip", { proposalId })).toMatchObject({
      structuredContent: { tripId: expect.any(String) },
    });
  });
});
