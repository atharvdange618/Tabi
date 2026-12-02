import type { Request, RequestHandler } from "express";
import type { Express } from "express";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Activity, BudgetSettings, Day, File, Reservation, Trip, TripMember, User } from "../models/index.ts";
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

function dbUser(clerkId = "owner") {
  return User.create({ clerkId, email: `${clerkId}@example.com`, name: clerkId });
}

async function call(name: string, args: Record<string, unknown>, clerkId = "owner") {
  const response = await request(app)
    .post("/mcp")
    .set("Accept", "application/json, text/event-stream")
    .set("Authorization", `Bearer ${clerkId}`)
    .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
    .expect(200);
  return CallToolResultSchema.parse(response.body.result);
}

function preview(id: string, clerkId = "owner") {
  return request(app).get(`/api/v1/trip-changes/${id}`).set("x-test-session", clerkId);
}

function approve(id: string, clerkId = "owner", body: Record<string, unknown> = {}) {
  return request(app).post(`/api/v1/trip-changes/${id}/approve`).set("x-test-session", clerkId).send(body);
}

async function seedTripWithDays(
  ownerId: Types.ObjectId,
  options: { title?: string; startDate?: string; endDate?: string } = {},
) {
  const startDate = options.startDate ?? "2027-06-01";
  const endDate = options.endDate ?? "2027-06-03";
  const trip = await Trip.create({
    title: options.title ?? "Goa trip",
    destination: "Goa",
    startDate: new Date(startDate),
    endDate: new Date(endDate),
    travelerCount: 2,
    isPublic: false,
    createdBy: ownerId,
  });
  await TripMember.create({
    tripId: trip._id,
    userId: ownerId,
    role: "owner",
    status: "active",
    invitedBy: ownerId,
    joinedAt: new Date(),
  });

  const days: InstanceType<typeof Day>[] = [];
  const startMs = Date.parse(startDate);
  const endMs = Date.parse(endDate);
  for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
    days.push(await Day.create({ tripId: trip._id, date: new Date(ms) }));
  }
  return { trip, days };
}

async function addMember(tripId: Types.ObjectId, userId: Types.ObjectId, role: "editor" | "viewer") {
  return TripMember.create({
    tripId,
    userId,
    role,
    status: "active",
    invitedBy: userId,
    joinedAt: new Date(),
  });
}

describe("MCP trip updates and deletion", () => {
  it("previews removed days and activities on date shrink, applies owner update, and stays idempotent on retry", async () => {
    const owner = await dbUser("owner");
    const { trip, days } = await seedTripWithDays(owner._id);
    const day3 = days[2]!;
    const doomed = await Activity.create({
      tripId: trip._id,
      dayId: day3._id,
      createdBy: owner._id,
      title: "Day 3 Beach",
      type: "activity",
      location: "Palolem",
      position: 1024,
    });
    const kept = await Activity.create({
      tripId: trip._id,
      dayId: days[0]!._id,
      createdBy: owner._id,
      title: "Day 1 Arrival",
      type: "activity",
      location: "Panaji",
      position: 1024,
    });
    await Trip.updateOne({ _id: trip._id }, {
      $set: {
        planning: {
          departureLocation: "Pune",
          itinerary: [
            { date: "2027-06-01", stops: [{ title: "Day 1 Arrival", costPaise: 0, activityId: kept._id.toString() }] },
            { date: "2027-06-03", stops: [{ title: "Day 3 Beach", costPaise: 4500, activityId: doomed._id.toString() }] },
          ],
        },
      },
    });

    const prepared = await call("prepare_trip_change", {
      action: "update",
      tripId: trip._id.toString(),
      fields: {
        title: "Short Goa trip",
        endDate: "2027-06-02",
        travelerCount: 4,
      },
    });
    expect(prepared.isError).toBeFalsy();
    const { proposalId } = z.object({ proposalId: z.string() }).parse(prepared.structuredContent);

    const rev = await preview(proposalId).expect(200);
    expect(rev.body.data).toMatchObject({
      action: "update",
      status: "pending",
      preview: {
        action: "update",
        fields: { title: "Short Goa trip", endDate: "2027-06-02", travelerCount: 4 },
        removedDays: [
          {
            date: "2027-06-03",
            activities: [{ activityId: doomed._id.toString(), title: "Day 3 Beach" }],
          },
        ],
      },
    });

    await approve(proposalId).expect(200);
    const first = await call("apply_trip_change", { proposalId });
    expect(first.isError).toBeFalsy();
    const retry = await call("apply_trip_change", { proposalId });
    expect(retry.structuredContent).toEqual(first.structuredContent);

    const updatedTrip = await Trip.findById(trip._id).lean();
    expect(updatedTrip).toMatchObject({ title: "Short Goa trip", travelerCount: 4 });
    expect(await Day.countDocuments({ tripId: trip._id })).toBe(2);
    expect(await Activity.findById(doomed._id)).toBeNull();
    expect(await Activity.findById(kept._id)).not.toBeNull();
    const prunedTrip = await Trip.findById(trip._id).lean();
    expect(prunedTrip?.planning?.itinerary?.map(({ date }) => date)).toEqual(["2027-06-01"]);
  });

  it("denies trip field edits to editors and viewers, while allowing editors to update itinerary", async () => {
    const owner = await dbUser("owner");
    const editor = await dbUser("editor");
    const viewer = await dbUser("viewer");
    const { trip, days } = await seedTripWithDays(owner._id);
    await addMember(trip._id, editor._id, "editor");
    await addMember(trip._id, viewer._id, "viewer");

    const day1Keep = await Activity.create({
      tripId: trip._id,
      dayId: days[0]!._id,
      createdBy: owner._id,
      title: "Keep me",
      type: "activity",
      location: "Panaji",
      position: 1024,
    });
    const day2Old = await Activity.create({
      tripId: trip._id,
      dayId: days[1]!._id,
      createdBy: owner._id,
      title: "Old stop",
      type: "activity",
      location: "Old Goa",
      position: 1024,
    });

    expect(await call("prepare_trip_change", {
      action: "update",
      tripId: trip._id.toString(),
      fields: { title: "Editor rename" },
    }, "editor")).toMatchObject({ isError: true });

    expect(await call("prepare_trip_change", {
      action: "update",
      tripId: trip._id.toString(),
      itineraryUpdates: [{
        date: "2027-06-02",
        stops: [{ title: "Viewer stop", type: "activity", location: "Goa", startTime: "10:00", endTime: "11:00", costPaise: 0 }],
      }],
    }, "viewer")).toMatchObject({ isError: true });

    const prepared = await call("prepare_trip_change", {
      action: "update",
      tripId: trip._id.toString(),
      itineraryUpdates: [{
        date: "2027-06-02",
        stops: [{
          title: "Basilica visit",
          type: "activity",
          location: "Old Goa",
          startTime: "10:00",
          endTime: "12:00",
          costPaise: 0,
        }],
      }],
    }, "editor");
    expect(prepared.isError).toBeFalsy();
    const { proposalId } = z.object({ proposalId: z.string() }).parse(prepared.structuredContent);

    await approve(proposalId, "editor").expect(200);
    const applied = await call("apply_trip_change", { proposalId }, "editor");
    expect(applied.isError).toBeFalsy();

    expect(await Activity.findById(day1Keep._id)).not.toBeNull();
    expect(await Activity.findById(day2Old._id)).toBeNull();
    const day2Acts = await Activity.find({ dayId: days[1]!._id }).lean();
    expect(day2Acts).toHaveLength(1);
    expect(day2Acts[0]?.title).toBe("Basilica visit");
  });

  it("rejects apply if a REST activity edit happens between preview and apply", async () => {
    const owner = await dbUser("owner");
    const { trip, days } = await seedTripWithDays(owner._id);
    const act = await Activity.create({
      tripId: trip._id,
      dayId: days[1]!._id,
      createdBy: owner._id,
      title: "Original activity",
      type: "activity",
      location: "Goa",
      position: 1024,
    });

    const prepared = await call("prepare_trip_change", {
      action: "update",
      tripId: trip._id.toString(),
      itineraryUpdates: [{
        date: "2027-06-02",
        stops: [{
          title: "Replacement activity",
          type: "activity",
          location: "Goa",
          startTime: "09:00",
          endTime: "10:00",
          costPaise: 0,
        }],
      }],
    });
    const { proposalId } = z.object({ proposalId: z.string() }).parse(prepared.structuredContent);
    await approve(proposalId).expect(200);

    // Concurrent REST edit to the activity on day 2
    await request(app)
      .patch(`/api/v1/trips/${trip._id}/days/${days[1]!._id}/activities/${act._id}`)
      .set("x-test-session", "owner")
      .send({ title: "Edited via REST" })
      .expect(200);

    const applied = await call("apply_trip_change", { proposalId });
    expect(applied.isError).toBe(true);
    expect(applied.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("changed") });

    // Original REST edit must remain untouched
    expect((await Activity.findById(act._id))?.title).toBe("Edited via REST");
  });

  it("rejects apply when the approved cost summary changes after approval", async () => {
    const owner = await dbUser("owner");
    const { trip, days } = await seedTripWithDays(owner._id);
    const untouched = await Activity.create({
      tripId: trip._id,
      dayId: days[2]!._id,
      createdBy: owner._id,
      title: "Untouched stop",
      type: "activity",
      location: "Palolem",
      position: 1024,
      estimatedCost: 10,
    });
    await BudgetSettings.create({ tripId: trip._id, totalBudget: 20 });

    const payload = {
      action: "update",
      tripId: trip._id.toString(),
      itineraryUpdates: [{
        date: "2027-06-02",
        stops: [{
          title: "Museum",
          type: "activity",
          location: "Old Goa",
          startTime: "10:00",
          endTime: "11:00",
          costPaise: 500,
        }],
      }],
    };

    const prepared = await call("prepare_trip_change", payload);
    const { proposalId } = z.object({ proposalId: z.string() }).parse(prepared.structuredContent);
    await approve(proposalId).expect(200);

    // Lowering the budget after approval changes the approved shortfall.
    await BudgetSettings.updateOne({ tripId: trip._id }, { $set: { totalBudget: 10 } });
    const budgetApply = await call("apply_trip_change", { proposalId });
    expect(budgetApply.isError).toBe(true);
    expect(budgetApply.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("changed") });

    // Raising an untouched day's cost changes the approved totals as well.
    await BudgetSettings.updateOne({ tripId: trip._id }, { $set: { totalBudget: 20 } });
    await Activity.updateOne({ _id: untouched._id }, { $set: { estimatedCost: 40 } });
    const costApply = await call("apply_trip_change", { proposalId });
    expect(costApply.isError).toBe(true);
    expect(costApply.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("changed") });

    // A fresh proposal sees the new costs and applies.
    const fresh = await call("prepare_trip_change", payload);
    const { proposalId: freshId } = z.object({ proposalId: z.string() }).parse(fresh.structuredContent);
    await approve(freshId).expect(200);
    const applied = await call("apply_trip_change", { proposalId: freshId });
    expect(applied.isError).toBeFalsy();
  });

  it("handles owner-only trip deletion with distinct destructive approval, cascade preview, stale-impact check, and idempotent retry", async () => {
    const owner = await dbUser("owner");
    const editor = await dbUser("editor");
    const viewer = await dbUser("viewer");
    const { trip, days } = await seedTripWithDays(owner._id, { title: "Delete Me Trip" });
    await addMember(trip._id, editor._id, "editor");
    await addMember(trip._id, viewer._id, "viewer");
    await Activity.create({
      tripId: trip._id,
      dayId: days[0]!._id,
      createdBy: owner._id,
      title: "Beach walk",
      type: "activity",
      location: "Goa",
      position: 1024,
    });
    await Reservation.create({
      tripId: trip._id,
      createdBy: owner._id,
      type: "hotel",
      title: "Beach Resort",
      status: "confirmed",
    });
    const seededFile = await File.create({
      tripId: trip._id,
      uploadedBy: owner._id,
      filename: "packing-list",
      originalName: "packing-list.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1024,
      cloudinaryId: "seeded-file",
      cloudinaryUrl: "https://res.cloudinary.com/demo/seeded-file.pdf",
      resourceType: "raw",
    });

    // Editor and viewer cannot propose delete
    expect(await call("prepare_trip_change", { action: "delete", tripId: trip._id.toString() }, "editor")).toMatchObject({ isError: true });
    expect(await call("prepare_trip_change", { action: "delete", tripId: trip._id.toString() }, "viewer")).toMatchObject({ isError: true });

    // Owner prepares delete
    const prepared = await call("prepare_trip_change", { action: "delete", tripId: trip._id.toString() });
    expect(prepared.isError).toBeFalsy();
    const { proposalId } = z.object({ proposalId: z.string() }).parse(prepared.structuredContent);

    const rev = await preview(proposalId).expect(200);
    expect(rev.body.data).toMatchObject({
      action: "delete",
      status: "pending",
      preview: {
        action: "delete",
        title: "Delete Me Trip",
        startDate: "2027-06-01",
        endDate: "2027-06-03",
        cascadeCounts: {
          days: 3,
          activities: 1,
          members: 3,
          reservations: 1,
        },
      },
    });

    // Plain approval without confirmDelete: true must fail for delete proposals
    await approve(proposalId, "owner", {}).expect(400);

    // Distinct destructive approval succeeds
    await approve(proposalId, "owner", { confirmDelete: true }).expect(200);
    expect((await preview(proposalId)).body.data.preview.fingerprint).toMatch(/^[0-9a-f]{64}$/);

    // Replacing a file keeps the count but changes its identity, so the fingerprint must reject apply
    await File.deleteOne({ _id: seededFile._id });
    await File.create({
      tripId: trip._id,
      uploadedBy: owner._id,
      filename: "replacement",
      originalName: "replacement.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048,
      cloudinaryId: "replacement-file",
      cloudinaryUrl: "https://res.cloudinary.com/demo/replacement-file.pdf",
      resourceType: "raw",
    });
    const replacedApply = await call("apply_trip_change", { proposalId });
    expect(replacedApply.isError).toBe(true);
    expect(replacedApply.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("changed") });
    await File.deleteMany({ tripId: trip._id });

    // If a new reservation is added after preview, cascade impact changed -> reject apply
    const extraRes = await Reservation.create({
      tripId: trip._id,
      createdBy: owner._id,
      type: "flight",
      title: "Late flight",
      status: "confirmed",
    });
    const staleApply = await call("apply_trip_change", { proposalId });
    expect(staleApply.isError).toBe(true);
    expect(staleApply.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("changed") });
    await Reservation.deleteOne({ _id: extraRes._id });

    // Expired delete proposal cannot apply
    await TripChangeProposal.updateOne({ _id: proposalId }, { expiresAt: new Date(0) });
    expect(await call("apply_trip_change", { proposalId })).toMatchObject({ isError: true });

    // Fresh proposal + revoked membership check
    const prepared2 = await call("prepare_trip_change", { action: "delete", tripId: trip._id.toString() });
    const { proposalId: proposalId2 } = z.object({ proposalId: z.string() }).parse(prepared2.structuredContent);
    await approve(proposalId2, "owner", { confirmDelete: true }).expect(200);

    await TripMember.updateOne({ tripId: trip._id, userId: owner._id }, { status: "removed" });
    expect(await call("apply_trip_change", { proposalId: proposalId2 })).toMatchObject({ isError: true });
    await TripMember.updateOne({ tripId: trip._id, userId: owner._id }, { status: "active" });

    // Restoring membership advanced the fingerprint, so the cancelled proposal stays stale
    expect(await call("apply_trip_change", { proposalId: proposalId2 })).toMatchObject({ isError: true });

    // Confirmed owner deletion succeeds and cascades
    const prepared3 = await call("prepare_trip_change", { action: "delete", tripId: trip._id.toString() });
    const { proposalId: proposalId3 } = z.object({ proposalId: z.string() }).parse(prepared3.structuredContent);
    await approve(proposalId3, "owner", { confirmDelete: true }).expect(200);

    const deleted = await call("apply_trip_change", { proposalId: proposalId3 });
    expect(deleted.isError).toBeFalsy();
    expect(deleted.structuredContent).toMatchObject({ deleted: true, tripId: trip._id.toString() });

    // Retrying returns the same receipt idempotently
    const retried = await call("apply_trip_change", { proposalId: proposalId3 });
    expect(retried.structuredContent).toEqual(deleted.structuredContent);

    // Trip and child records are gone, and trip disappears from My Trips
    expect(await Trip.findById(trip._id)).toBeNull();
    expect(await Day.countDocuments({ tripId: trip._id })).toBe(0);
    expect(await Activity.countDocuments({ tripId: trip._id })).toBe(0);
    expect(await Reservation.countDocuments({ tripId: trip._id })).toBe(0);
    expect(await TripMember.countDocuments({ tripId: trip._id })).toBe(0);

    const mine = await request(app).get("/api/v1/trips").set("x-test-session", "owner").expect(200);
    expect(mine.body.data).toEqual([]);
  });
});
