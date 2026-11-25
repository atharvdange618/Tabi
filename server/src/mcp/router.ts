import { clerkClient } from "@clerk/express";
import { getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router, type ErrorRequestHandler } from "express";
import { z } from "zod";
import logger from "../lib/logger.ts";
import { findDbUser } from "../middleware/auth.ts";
import { registerTripTools, tripCreationInstructions } from "./trips.ts";

const scope = "profile";

export function createMcpRouter(
  resourceUrl: string | undefined,
  publishableKey: string,
  secretKey: string,
  clientUrl: string,
): Router {
  const resource = URL.parse(resourceUrl ?? "");
  const local =
    resource?.hostname === "localhost" || resource?.hostname === "127.0.0.1";
  if (
    resource?.pathname !== "/mcp" ||
    resource.href !== resourceUrl ||
    resource.username ||
    resource.password ||
    resource.search ||
    resource.hash ||
    !(resource.protocol === "https:" || (local && resource.protocol === "http:"))
  ) {
    throw new Error("MCP_RESOURCE_URL must be a canonical HTTPS /mcp URL or an HTTP localhost /mcp URL");
  }

  const key = /^pk_test_([A-Za-z0-9+/=]+)$/.exec(publishableKey);
  const host = Buffer.from(key?.[1] ?? "", "base64").toString("utf8");
  if (!/^[a-z0-9.-]+\$$/.test(host) || !secretKey.startsWith("sk_test_")) {
    throw new Error("MCP requires Clerk development keys");
  }
  const issuer = `https://${host.slice(0, -1)}`;
  const jwtIssuer = z.object({ iss: z.literal(issuer) });
  const metadataUrl = new URL(getOAuthProtectedResourceMetadataUrl(resource));
  const router = Router({ strict: true, caseSensitive: true });
  const challenge = `resource_metadata="${metadataUrl.href}", scope="${scope}"`;

  function matchesVerifiedIssuer(token: string): boolean {
    // Clerk introspects opaque tokens against this instance's Backend API.
    if (token.startsWith("oat_")) {
      return true;
    }
    const [, payload] = token.split(".");
    if (!payload) {
      return false;
    }
    try {
      const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      return jwtIssuer.safeParse(claims).success;
    } catch {
      return false;
    }
  }

  router.get(metadataUrl.pathname, (_req, res) => {
    res.json({
      resource: resource.href,
      authorization_servers: [issuer],
      scopes_supported: [scope],
    });
  });

  router.all(resource.pathname, async (req, res) => {
    if (req.headers.origin && req.headers.origin !== resource.origin) {
      res.status(403).json({ error: "Invalid origin" });
      return;
    }

    const authorization = req.headers.authorization;
    const state =
      authorization && /^Bearer \S+$/i.test(authorization)
        ? await clerkClient.authenticateRequest(
            new Request(resource, { headers: { authorization } }),
            {
              acceptsToken: "oauth_token",
              audience: resource.href,
              clockSkewInMs: 0,
            },
          )
        : undefined;
    const auth = state?.isAuthenticated && matchesVerifiedIssuer(state.token)
      ? state.toAuth()
      : undefined;
    if (auth?.tokenType !== "oauth_token" || !auth.userId) {
      const error = authorization ? 'error="invalid_token", ' : "";
      res.set("WWW-Authenticate", `Bearer ${error}${challenge}`);
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (!auth.scopes.includes(scope)) {
      res.set("WWW-Authenticate", `Bearer error="insufficient_scope", ${challenge}`);
      res.status(403).json({ error: "Insufficient scope" });
      return;
    }
    if (req.method !== "POST") {
      res.set("Allow", "POST");
      res.status(405).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed" },
        id: null,
      });
      return;
    }

    const clerkId = auth.userId;
    const server = new McpServer(
      { name: "tabi-dev", version: "0.1.0" },
      { instructions: tripCreationInstructions },
    );
    registerTripTools(server, clerkId, clientUrl);
    server.registerTool(
      "whoami",
      { description: "Get the connected Tabi account ID." },
      async () => {
        try {
          const user = await findDbUser(clerkId).select("_id").lean();
          if (user) {
            return { content: [{ type: "text", text: user._id.toString() }] };
          }
          return {
            isError: true,
            content: [{ type: "text", text: "Open Tabi first to set up your account." }],
          };
        } catch {
          logger.error("Failed to resolve MCP account");
          return {
            isError: true,
            content: [{ type: "text", text: "Unable to resolve the Tabi account." }],
          };
        }
      },
    );

    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    res.on("close", () => {
      void server.close().catch(() => logger.error("Failed to close MCP transport"));
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });

  const handleMcpError: ErrorRequestHandler = (_error: unknown, _req, res, next) => {
    logger.error("MCP request failed");
    if (res.headersSent) {
      next();
      return;
    }
    res.status(500).json({ error: "Internal server error" });
  };
  router.use(handleMcpError);

  return router;
}
