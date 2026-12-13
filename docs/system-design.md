# System Design

> Last updated: 2026-12-13. The deployable units, hosting, routing, and failure behaviour around Tabi. Code structure and request lifecycle live in [`architecture.md`](architecture.md); this file owns everything that runs outside the process.

---

## Deployable Units

| Unit         | Runtime                                              | Host                                            | Entry point                                                         |
| ------------ | ---------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------- |
| Client       | Node.js 24, Next.js production server (`next start`) | Hostinger KVM2, behind the panel-nginx vhost    | `client/package.json` `start` script                                |
| Server       | Node.js 24, compiled Express under PM2               | Hostinger KVM2, same machine as the client      | `dist/server/index.js`, run from `server/` (`ecosystem.config.cjs`) |
| Database     | MongoDB Atlas M0 in production, MongoDB 8 locally    | Atlas cloud / local Compose                     | Mongoose connection string in `MONGODB_URI`                         |
| MCP endpoint | Inside the server process, no separate unit          | Same Express process on port 5000 in production | `POST /mcp`, mounted only when `MCP_ENABLED === "true"`             |

Three external services wrap the units: Clerk owns authentication, Cloudinary owns media storage, and Resend sends invite email. MCP clients (Codex, OpenCode) are not deployable units; they connect to `/mcp` with a Clerk OAuth token and act as the signed-in traveler.

---

## Topology

```mermaid
graph LR
    subgraph Hostinger KVM2
        NGINX["nginx<br/>tabi.atharvdange.com"]
        CLIENT["Next.js client<br/>panel app port"]
        SERVER["Express server<br/>PM2, 127.0.0.1:5000"]
    end

    ATLAS["MongoDB Atlas<br/>M0 cluster"]
    CLERK["Clerk"]
    CLOUD["Cloudinary"]
    RESEND["Resend"]

    NGINX -->|"/" page routes| CLIENT
    NGINX -->|"/mcp" and oauth metadata| SERVER
    CLIENT -->|"rewrite /api/:path* via API_URL"| SERVER
    SERVER -->|"Mongoose"| ATLAS
    SERVER -->|"SDK upload and delete"| CLOUD
    SERVER -->|"invite email"| RESEND
    CLIENT -->|"session and sign-in UI"| CLERK
    CLERK -->|"user.created / user.updated webhook"| SERVER
```

The client and server share one machine and one public hostname. nginx terminates TLS and splits traffic by path; the Next.js rewrite covers `/api` only, which is why the vhost carries its own `/mcp` locations.

---

## External Services

| Service       | Role                                                               | Trust boundary                                                                                                                   | Failure behaviour                                                                                                             |
| ------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Clerk         | Sessions, sign-in UI, webhooks for user sync, OAuth tokens for MCP | Server verifies JWTs on every REST request and accepts only `oauth_token` values with the MCP resource URL as audience on `/mcp` | No session returns 401 at `requireAuthentication`; a bad MCP token returns 401 from the MCP router                            |
| Cloudinary    | File binaries: uploads, cover images, PDFs                         | Credentials are server-only. Files flow client to server to Cloudinary, never client to Cloudinary directly                      | A failed asset delete throws and the Mongo document stays, so the two stores do not drift silently                            |
| Resend        | Invite email                                                       | Server-only key, optional locally                                                                                                | Without `RESEND_API_KEY` the server constructs no client and logs the email instead of sending it (`server/src/lib/email.ts`) |
| MongoDB Atlas | All application data, 17 collections                               | Connection string is a server secret                                                                                             | Transactions require a replica set; Atlas provides one, and a standalone `mongod` rejects the sessions the server opens       |

---

## Request Routing

The production vhost is kept in the repo as a template at [`deploy/vhost.txt`](../deploy/vhost.txt). Placeholders such as `{{ssl_certificate}}` and `{{app_port}}` are filled by the Hostinger panel at install time, so the file is the routing record, not a ready-to-copy config.

| Location                                    | Target                               | Notes                                                                                   |
| ------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------- |
| `/`                                         | Next.js client on the panel app port | WebSocket upgrade headers are set, though the app itself polls instead of using sockets |
| `= /mcp`                                    | Express on `127.0.0.1:5000`          | Exact match only. `client_max_body_size 10m`, `proxy_read_timeout 300`                  |
| `^~ /.well-known/oauth-protected-resource/` | Express on `127.0.0.1:5000`          | MCP discovery metadata. The `^~` prefix outranks the regex below it                     |
| `~ /.well-known`                            | Served without basic auth            | Lets ACME and similar well-known paths through                                          |
| Everything else                             | Redirect to HTTPS                    | Plain HTTP returns a permanent redirect to the same URL on https                        |

The vhost serves two hostnames, `tabi.atharvdange.com` and `tabi.atharvdangedev.in`, with HTTP/2 on and HTTP/3 off. Proxy timeouts on the client location are 900 seconds; buffering is sized for large uploads at 128k initial and 4 joined 256k buffers.

On the client side, `next.config.ts` rewrites `/api/:path*` to `${API_URL}/api/:path*`, defaulting `API_URL` to `http://localhost:5000`. Browser calls therefore reach Express through the Next server, and CORS applies to direct cross-origin calls such as the MCP path.

---

## Local Development Stack

`docker compose up --watch` runs the whole system from the one workspace image (`Dockerfile`: `node:24-slim`, corepack pnpm, frozen lockfile install).

| Service  | Image or command                        | Notes                                                                                                                                                                                           |
| -------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mongo`  | `mongo:8` with `--replSet rs0`          | Single-node replica set on loopback only (`127.0.0.1:27017`), because the server uses transactions and the database has no auth. A healthcheck runs `rs.initiate` until the node accepts writes |
| `server` | `pnpm --filter server dev`, `PORT=8000` | `MONGODB_URI` points at `mongo:27017` with `replicaSet=rs0`. Starts only after mongo reports healthy                                                                                            |
| `client` | `pnpm --filter client dev`              | `API_URL=http://server:8000` so server-side fetches inside the container reach the server service instead of `localhost`                                                                        |

Watch sync pushes `./server`, `./client`, and `./shared` into the running containers and rebuilds the image when a `package.json` or the lockfile changes. Production never uses Compose: PM2 runs the compiled server and the panel runs the client build.

---

## Environment and Secrets

Server variables, from `server/.env.example` (names only; values live in the deployment's own `.env`):

| Variable                                                               | Purpose                                                              |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `PORT`                                                                 | Express listen port (8000 locally, 5000 in production per the vhost) |
| `MONGODB_URI`                                                          | Atlas connection string                                              |
| `CLERK_SECRET_KEY`                                                     | JWT verification and webhook handling                                |
| `CLERK_PUBLISHABLE_KEY`                                                | Decodes the Clerk instance for MCP audience and issuer checks        |
| `CLERK_WEBHOOK_SECRET`                                                 | Svix signature verification on the raw-body webhook route            |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Media storage                                                        |
| `CLIENT_URL`                                                           | The one origin CORS allows                                           |
| `RESEND_API_KEY`                                                       | Optional. Invite email logs instead of sending when unset            |
| `MCP_ENABLED`, `MCP_RESOURCE_URL`                                      | Gates the `/mcp` router and pins its canonical URL                   |

The client reads `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_APP_URL` in the browser, plus the server-only `API_URL` for rewrites and server-side fetches. There is no client `.env.example` in the repo. Clerk's publishable key reaches the client through the Clerk SDK's own environment handling. The separation rule is unchanged from [`architecture.md`](architecture.md#environment-variable-separation): secrets live on the server, and nothing prefixed `NEXT_PUBLIC_` may carry one.

---

## Scaling and Limits

| Limit                   | Value in code or config                                             | Source                                                                |
| ----------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Server processes        | 1 PM2 fork-mode instance                                            | `ecosystem.config.cjs`                                                |
| Server memory ceiling   | Restart at 256M resident memory                                     | `max_memory_restart: "256M"`                                          |
| JSON body size          | 10 MB                                                               | `express.json()` in `server/src/app.ts`                               |
| MCP request body        | 10 MB, 300 second read timeout                                      | vhost `= /mcp` location                                               |
| Notification delivery   | Client polls every 10 seconds, no WebSocket layer                   | [`architecture.md`](architecture.md#notification-system-architecture) |
| Pending invites         | Expire after 7 days (TTL index)                                     | [`database-design.md`](database-design.md)                            |
| Notifications           | Expire after 90 days (TTL index)                                    | [`database-design.md`](database-design.md)                            |
| Unapplied MCP proposals | Expire at `purgeAt` (TTL index); applied proposals stay as receipts | [`database-design.md`](database-design.md#17-trip-change-proposals)   |

What breaks first is the single server process: one fork-mode instance under a 256 MB restart ceiling, on the same small VPS as the client. Every authenticated request also pays a membership lookup against `tripmembers`, which is indexed for exactly that query. Horizontal scaling would need sticky or stateless changes the current design does not make: the notification emitter is an in-process singleton, sessions live in transactions against one Mongo primary, and PM2 runs one instance. That is an accepted scope limit for this deployment size, not an oversight, and the polling design keeps it true without extra infrastructure.

---

## Reliability

- **Transactions everywhere it matters.** Trip creation, date reconciliation, the delete cascade, ownership transfer, and MCP proposal apply run inside a Mongo transaction, so a failure midway rolls the whole write back instead of leaving half a trip. Both production Atlas and the local replica-set Mongo exist for this reason.
- **Idempotent agent writes.** Applying an MCP proposal re-reads the trip, its cost estimate, and its confirmed reservations. If any changed since approval, the apply fails and asks for a fresh proposal. `appliedAt` plus `tripId` make a retried apply return the same result instead of writing twice.
- **PM2 restarts with backoff.** `exp_backoff_restart_delay: 100` spaces crash restarts, `max_memory_restart: "256M"` recycles a leaking process, and logs rotate under `logs/` (`server-error.log`, `server-out.log`).
- **Email degrades to a log.** No Resend key means invite mail is logged, not lost silently and not faked as sent.
- **Two-store deletes fail loud.** Cloudinary deletion runs before the Mongo document is removed, and anything other than `ok` or `not found` from Cloudinary throws, leaving the document in place for a retry.

---

## Deployment Pipeline

There is no CI configuration in this repo: no `.github/workflows/` folder exists. Deployment is manual and host-driven.

1. Build the server with `tsc` (`pnpm --filter server build`) and restart the PM2 process from `ecosystem.config.cjs`, which runs `dist/server/index.js` from `server/` with `--env-file-if-exists=.env` in production mode.
2. Build and start the client through the Hostinger panel so the vhost's `{{app_port}}` placeholder points at the Next.js process.
3. Install [`deploy/vhost.txt`](../deploy/vhost.txt) through the panel, which fills the certificate, log, and port placeholders. The `/mcp` and oauth-metadata locations must survive any panel regeneration, or MCP requests never reach Express.
4. To enable MCP on an environment, set `MCP_ENABLED=true` and `MCP_RESOURCE_URL` to the exact canonical URL, and register that same URL as an MCP server in Clerk. Client setup and checks live in [`mcp.md`](mcp.md).

---

## Cost

Recorded in [`architecture.md`](architecture.md#deployment-architecture) and repeated here only as the unit costs: MongoDB Atlas on the free M0 tier, Cloudinary on its free tier, Clerk on its free tier up to 10k MAU, and one small Hostinger KVM2 VPS carrying both processes behind nginx. The constraint that shaped these choices was a hackathon budget of zero, and the free tiers are the reason each service earned its place.
