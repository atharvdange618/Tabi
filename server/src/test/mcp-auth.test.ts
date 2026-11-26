import { generateKeyPairSync, sign } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Express } from "express";
import { Trip, TripMember, User } from "../models/index.ts";
import { TripChangeProposal } from "../models/TripChangeProposal.ts";

const issuer = "https://tabi-test.clerk.accounts.dev";
const resource = "https://tabi-dev.example.com/mcp";
const metadataPath = "/.well-known/oauth-protected-resource/mcp";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });

function token(
  subject: string,
  claims: Record<string, unknown> = {},
  type = "at+jwt",
  category?: string,
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: issuer,
    sub: subject,
    aud: resource,
    client_id: "test-client",
    jti: "test-token",
    scope: "profile",
    iat: now - 120,
    exp: now + 300,
    ...claims,
  };
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: type, kid: "test-key", cat: category })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${body}`), keys.privateKey);
  return `${header}.${body}.${signature.toString("base64url")}`;
}

let app: Express;

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("CLERK_PUBLISHABLE_KEY", `pk_test_${Buffer.from(`${new URL(issuer).host}$`).toString("base64")}`);
  vi.stubEnv("CLERK_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("CLERK_JWT_KEY", keys.publicKey.export({ type: "spki", format: "pem" }).toString());
  vi.stubEnv("MCP_ENABLED", "true");
  vi.stubEnv("MCP_RESOURCE_URL", resource);
  ({ default: app } = await import("../app.ts"));
});

afterAll(() => vi.unstubAllEnvs());

function listTripsCall() {
  return request(app)
    .post("/mcp")
    .set("Accept", "application/json, text/event-stream")
    .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_trips", arguments: {} } });
}

describe("MCP account linking", () => {
  it("advertises the exact resource and its Clerk issuer", async () => {
    const response = await request(app).get(metadataPath).expect(200);

    expect(response.body).toMatchObject({
      resource,
      authorization_servers: [issuer],
      scopes_supported: ["profile"],
    });
  });

  it("challenges an unauthenticated call with the discovery URL", async () => {
    const response = await listTripsCall().expect(401);

    expect(response.headers["www-authenticate"]).toContain(
      `resource_metadata="https://tabi-dev.example.com${metadataPath}"`,
    );
  });

  it.each([
    ["wrong audience", { aud: "https://another.example.com/mcp" }, "at+jwt"],
    ["different resource path", { aud: `${resource}/` }, "at+jwt"],
    ["missing audience", { aud: undefined }, "at+jwt"],
    ["wrong issuer", { iss: "https://other.clerk.accounts.dev" }, "at+jwt"],
    ["expired access token", { exp: 1 }, "at+jwt"],
    ["session token", { sid: "session-test" }, "JWT"],
    ["machine token", {}, "mt+jwt"],
  ])("rejects a %s", async (_name, claims, type) => {
    await listTripsCall().set("Authorization", `Bearer ${token("user_test", claims, type)}`).expect(401);
  });

  it("requires the profile scope", async () => {
    await listTripsCall().set("Authorization", `Bearer ${token("user_test", { scope: "openid" })}`).expect(403);
  });

  it("keeps repeated and concurrent calls bound to the verified account", async () => {
    const [first, second] = await Promise.all([
      User.create({ clerkId: "user_first", email: "first@example.com", name: "First traveler" }),
      User.create({ clerkId: "user_second", email: "second@example.com", name: "Second traveler" }),
    ]);
    const [firstTrip, secondTrip] = await Promise.all([
      Trip.create({ title: "First trip", destination: "Goa", startDate: new Date("2027-01-10"), endDate: new Date("2027-01-12"), createdBy: first._id }),
      Trip.create({ title: "Second trip", destination: "Pune", startDate: new Date("2027-02-10"), endDate: new Date("2027-02-12"), createdBy: second._id }),
    ]);
    await Promise.all([
      TripMember.create({ tripId: firstTrip._id, userId: first._id, role: "owner", status: "active", invitedBy: first._id }),
      TripMember.create({ tripId: secondTrip._id, userId: second._id, role: "owner", status: "active", invitedBy: second._id }),
    ]);
    const firstToken = token(first.clerkId);
    const secondToken = token(second.clerkId);
    const call = (accessToken: string) =>
      listTripsCall().set("Authorization", `Bearer ${accessToken}`).expect(200);

    const firstCall = await call(firstToken);
    const [repeatedCall, concurrentCall] = await Promise.all([call(firstToken), call(secondToken)]);

    expect(firstCall.body.result.structuredContent.trips).toMatchObject([{ tripId: firstTrip._id.toString() }]);
    expect(repeatedCall.body.result.structuredContent.trips).toMatchObject([{ tripId: firstTrip._id.toString() }]);
    expect(concurrentCall.body.result.structuredContent.trips).toMatchObject([{ tripId: secondTrip._id.toString() }]);
  });

  it("requires a session token to approve a proposal prepared with OAuth", async () => {
    const user = await User.create({
      clerkId: "user_proposer", email: "proposer@example.com", name: "Traveler",
    });
    const authorization = `Bearer ${token(user.clerkId)}`;
    const response = await request(app)
      .post("/mcp")
      .set("Accept", "application/json, text/event-stream")
      .set("Authorization", authorization)
      .send({
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: {
          name: "prepare_trip_change",
          arguments: {
            title: "Goa trip", departureLocation: "Pune", destination: "Goa",
            startDate: "2027-01-10", endDate: "2027-01-12",
          },
        },
      })
      .expect(200);
    const { proposalId } = response.body.result.structuredContent;
    const path = `/api/v1/trip-changes/${proposalId}`;
    await request(app).post(`${path}/approve`).set("Authorization", authorization).expect(401);
    expect((await TripChangeProposal.findById(proposalId))?.approvedAt).toBeUndefined();

    const sessionToken = token(user.clerkId, {
      aud: undefined, client_id: undefined, jti: undefined, scope: undefined,
      nbf: Math.floor(Date.now() / 1000) - 120,
      sid: "sess_test",
    }, "JWT", "cl_B7d4PD111AAA");
    const review = await request(app).get(path).set("Authorization", `Bearer ${sessionToken}`);
    expect(review.status, review.headers["x-clerk-auth-reason"]).toBe(200);
    await request(app).post(`${path}/approve`).set("Authorization", `Bearer ${sessionToken}`).expect(200);
    expect((await TripChangeProposal.findById(proposalId))?.approvedAt).toBeInstanceOf(Date);
  });
});
