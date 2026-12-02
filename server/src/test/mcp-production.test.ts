import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Express } from "express";

const issuer = "https://clerk.tabi.example.com";
const resource = "https://tabi.example.com/mcp";
const metadataPath = "/.well-known/oauth-protected-resource/mcp";
const publishableKey = `pk_live_${Buffer.from(`${new URL(issuer).host}$`).toString("base64")}`;

let app: Express;

beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("CLERK_PUBLISHABLE_KEY", publishableKey);
  vi.stubEnv("CLERK_SECRET_KEY", "sk_live_fixture");
  vi.stubEnv("MCP_ENABLED", "true");
  vi.stubEnv("MCP_RESOURCE_URL", resource);
  ({ default: app } = await import("../app.ts"));
});

afterAll(() => vi.unstubAllEnvs());

describe("MCP with production settings", () => {
  it("mounts the protected resource metadata outside development", async () => {
    const response = await request(app).get(metadataPath).expect(200);

    expect(response.body).toMatchObject({
      resource,
      authorization_servers: [issuer],
      scopes_supported: ["profile"],
    });
  });

  it("challenges an unauthenticated tool call", async () => {
    const response = await request(app).post("/mcp").send({}).expect(401);

    expect(response.headers["www-authenticate"]).toContain(
      `resource_metadata="https://tabi.example.com${metadataPath}"`,
    );
  });

  it("requires authentication for proposal review and approval", async () => {
    const proposalPath = "/api/v1/trip-changes/000000000000000000000001";

    await request(app).get(proposalPath).expect(401);
    await request(app).post(`${proposalPath}/approve`).send({}).expect(401);
  });

  it("derives the issuer from production keys", async () => {
    const { createMcpRouter } = await import("../mcp/router.ts");

    expect(() =>
      createMcpRouter(resource, publishableKey, "sk_live_fixture", "https://tabi.example.com"),
    ).not.toThrow();
  });

  it("rejects keys from different Clerk instances", async () => {
    const { createMcpRouter } = await import("../mcp/router.ts");

    expect(() =>
      createMcpRouter(resource, publishableKey, "sk_test_fixture", "https://tabi.example.com"),
    ).toThrow("MCP requires keys from one Clerk instance");
  });
});
