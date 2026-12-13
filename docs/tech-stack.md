# Tech Stack

> Last updated: 2026-12-13.

## Frontend

| Technology                  | Version   | Role                                                    |
| --------------------------- | --------- | ------------------------------------------------------- |
| **Next.js**                 | 16.2      | App Router, SSR, metadata API, `/api` rewrite to Express |
| **React**                   | 19.2      | UI rendering                                            |
| **TypeScript**              | 5.x       | Type safety across the client codebase                  |
| **Tailwind CSS**            | 4.x       | Utility-first styling                                   |
| **shadcn/ui**               | 3.8       | Component primitives on top of `radix-ui` 1.4           |
| **TanStack Query**          | 5.90      | Server state, caching, mutations, polling               |
| **Zustand**                 | 5.x       | Client UI state (active tab, sidebar, palette)          |
| **React Hook Form**         | 7.71      | Form state                                              |
| **Zod**                     | 4.3       | Schema validation shared with the server                |
| **Axios**                   | 1.13      | HTTP client with Clerk JWT interceptor                  |
| **Clerk (Next.js SDK)**     | 6.39      | Auth UI, session, route protection in `proxy.ts`        |
| **Sonner**                  | 2.x       | Toast notifications                                     |
| **Lucide React**            | 0.575     | Icons                                                   |
| **Leaflet + react-leaflet** | 1.9 / 5   | Map view for activities                                 |
| **react-leaflet-cluster**   | 4.x       | Marker clustering at low zoom                           |
| **@dnd-kit**                | 6 / 10    | Drag-to-reorder activities and checklists               |
| **react-day-picker**        | 9.14      | Calendar view                                           |
| **Recharts**                | 3.7       | Budget charts                                           |
| **react-pdf**               | 10.4      | In-app PDF preview for uploaded files                   |
| **emoji-mart**              | 5.6       | Emoji picker for comment reactions                      |
| **Vitest**                  | 4.x       | Client test runner                                      |
| **ESLint**                  | 9.x       | Linting (`eslint-config-next` 16.1.6), `npm run lint`   |

---

## Backend

| Technology                | Version | Role                                            |
| ------------------------- | ------- | ----------------------------------------------- |
| **Node.js**               | 24      | Runtime for the compiled `dist/server/index.js` |
| **pnpm**                  | 12.10   | Package manager and workspace                   |
| **Express.js**            | 5.2     | HTTP server and routing                         |
| **TypeScript**            | 6.0     | Type safety, compiled with `tsc`                |
| **Mongoose**              | 9.2     | MongoDB schemas, models, transactions           |
| **MongoDB driver**        | via Mongoose | Session-scoped transactions                |
| **Clerk (Express SDK)**   | 2.1.70  | JWT and OAuth token verification                |
| **Zod**                   | 4.3     | Request validation, env validation, MCP schemas |
| **Multer**                | 2.x     | Multipart parsing for file uploads              |
| **Cloudinary SDK**        | 2.9     | File storage and deletion                       |
| **Resend**                | 6.x     | Invite email; optional locally                  |
| **Svix**                  | 1.86    | Clerk webhook signature verification            |
| **Helmet**                | 8.x     | Security headers                                |
| **HPP**                   | 0.2     | HTTP parameter pollution protection             |
| **cors**                  | 2.x     | Cross-origin policy from `CLIENT_URL`           |
| **Winston**               | 3.x     | Application log file rotation                   |
| **pino + pino-http**      | 10 / 11 | Structured request logging                      |
| **MCP TypeScript SDK**    | 1.32    | Streamable HTTP transport and tool registration |
| **Vitest**                | 4.x     | Test runner                                     |
| **Supertest**             | 7.x     | HTTP integration tests against the Express app  |
| **mongodb-memory-server** | 11.x    | In-memory MongoDB per test suite                |
| **ESLint**                | 10.x    | Linting, `eslint .` in the server package        |

---

## Database

| Technology                       | Role                                             |
| -------------------------------- | ------------------------------------------------ |
| **MongoDB Atlas** (M0 free tier) | Primary database in production, 17 collections   |
| **MongoDB 8**                    | Local dev via Docker Compose, single-node replica set |
| **Mongoose**                     | Schema enforcement, query API, indexes, transactions |

**17 collections:** `users`, `trips`, `tripmembers`, `pendinginvites`, `days`, `activities`, `comments`, `checklists`, `checklistitems`, `files`, `reservations`, `budgetsettings`, `expenses`, `settlements`, `polls`, `notifications`, `tripchangeproposals`.

Collection names are Mongoose defaults: the model name lowercased and pluralized. There is no `collection:` override, so `TripMember` is `tripmembers`, not `trip_members`.

---

## Infrastructure & External Services

| Service           | Platform               | Purpose                                                |
| ----------------- | ---------------------- | ------------------------------------------------------ |
| **Client**        | Hostinger KVM2         | Next.js frontend, same domain as the API               |
| **API Server**    | Hostinger KVM2         | Express process managed by PM2 (`ecosystem.config.cjs`) |
| **Reverse proxy** | nginx                  | TLS, HTTP/2, one domain for the client, `/api` and `/mcp` |
| **Database**      | MongoDB Atlas          | Managed M0 cluster in production                       |
| **Local stack**   | Docker Compose         | Mongo replica set, server and client with watch sync   |
| **Auth**          | Clerk                  | Sessions, OAuth for MCP, user webhooks                 |
| **Media Storage** | Cloudinary             | Uploads, PDFs, cover images                            |
| **Email**         | Resend                 | Invite emails (logs instead when unset)                |

The server runs as a compiled Node process under PM2, not on Bun and not as serverless functions. Transactions require a replica set, which both Atlas and the Compose Mongo provide.

---

## Shared Code

| Path                          | Contents                                                       |
| ----------------------------- | -------------------------------------------------------------- |
| `shared/types/index.ts`       | TypeScript interfaces for the 16 persisted entities and enums  |
| `shared/validations/index.ts` | Zod schemas for REST create/update payloads                    |
| `shared/validations/mcp.ts`   | MCP proposal schemas, previews and cost estimates              |
| `shared/constants.ts`         | Cross-package constants                                        |

Client and server import `shared` as a workspace package. The client transpiles it through Next.js (`transpilePackages`), and the server compiles it with `tsc`. No publishing step.

---

## Design System

- **Aesthetic:** Neobrutalism + pastel palette
- **Colors:** Cream `#FAFAF8`, Blue `#93CDFF`, Peach `#FFD6C0`, Mint `#B8F0D4`, Lemon `#FFF3B0`, Coral `#FFB8B8`
- **Typography:** Space Grotesk (display), DM Sans (body), JetBrains Mono (IDs and confirmation numbers), Noto Sans JP (kanji)
- **Components:** shadcn/ui primitives plus Tailwind. Inline styles cover dynamic values that cannot be static classes (calendar pixel math, progress widths, animation delays).
