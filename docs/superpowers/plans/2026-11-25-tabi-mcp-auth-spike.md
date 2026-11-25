# Tabi MCP account-linking spike

Task 1 local verification ran on November 25, 2026, with Codex CLI `0.171.0-alpha.13.2`, Clerk Express `2.1.70` and MCP SDK `1.32.0`.

- All 86 health and trip baseline tests passed before and after the Clerk Express upgrade. All 357 server tests passed, including 10 MCP tests using locally signed tokens and an ephemeral MongoDB.
- The probe resolves two distinct Tabi accounts from verified token subjects. Tests cover the discovery document, missing token challenge, missing and wrong audiences, expired tokens, session and machine token rejection, and the required `profile` scope.
- The development Clerk issuer returned OAuth metadata and advertised PKCE with `S256`. It advertised neither CIMD nor dynamic registration, and it has no pre-registered OAuth apps.
- A live loopback HTTP smoke test returned the exact resource metadata with `200` and the MCP discovery challenge with `401`. Codex reached registration and stopped with `Dynamic client registration not supported` before browser consent.
- `@clerk/mcp-tools` 1.0.0 is inside the repository’s seven-day package window until November 28, 2026, at 4:19 a.m. IST. The probe uses Clerk’s documented `authenticateRequest` verifier with the MCP SDK transport. [Clerk Express verifier](https://clerk.com/docs/expressjs/guides/ai/mcp/build-mcp-server#verify-tokens-yourself).

## Live Codex smoke test

Atharv registered `http://localhost:8000/mcp` in the Tabi development instance. The issuer then advertised Client ID Metadata Documents. Codex generated a consent request with `S256` PKCE and the exact registered resource URI. [Clerk setup](https://clerk.com/docs/expressjs/guides/ai/mcp/connect-mcp-client).

Atharv completed Codex CLI browser consent using a Tabi development account. The direct MCP call through the installed Codex app-server returned `whoami` and matched the expected Tabi account ID in an ephemeral MongoDB. The loopback request log recorded only methods, response status and credential presence.

All 358 server tests passed, including 11 MCP tests. The expanded suite covers exact audience matching, wrong issuer and repeated and concurrent calls for two accounts. The wrong-issuer case exposed that this Clerk SDK version accepted a token signed by the configured test key even when its issuer differed. The router now checks the JWT issuer after Clerk verifies the token.

A fresh Codex consent after switching the development instance to opaque tokens produced a token bound to `http://localhost:8000/mcp`. The probe verified `whoami` before revocation. Clerk’s OAuth discovery document advertised the revocation endpoint. It returned `200` for the development grant, and Tabi rejected the same token with `401` and an `invalid_token` challenge. [Clerk token formats](https://clerk.com/docs/guides/development/machine-auth/token-formats).

The local Docker API initially returned `404` for MCP because its image predated the router. `docker compose build server` followed by `docker compose up -d --no-deps --no-build server` switched the API to the current image. Health and protected-resource metadata returned `200`, and `/mcp` returned the expected unauthenticated `401` at the exact registered URL. Atharv then completed fresh Codex consent, and `whoami` resolved the signed-in account through the Docker API and its local MongoDB.

Atharv confirmed that the Docker-backed consent used a different development account from the revocation test. Both live grants resolved to a Tabi account through `whoami`.

The temporary ngrok HTTPS proxy served the exact protected-resource metadata and returned `401` for unauthenticated, expired and wrong-audience requests. A locally signed test token for the HTTPS audience returned the expected disposable fixture account. The proxy returned `404` for the regular health route and ran with request inspection disabled.

Atharv registered the temporary HTTPS resource in Clerk Development and approved live Codex consent. The request used CIMD, `S256` PKCE and the exact HTTPS audience. One `whoami` call resolved the development account through the proxy. Clerk returned `200` for the test grant revocation. A replay over local loopback returned `401 invalid_token`, and the temporary Codex login was cleared. The public discovery URL returned `404` after the test and the local ngrok agent listed no active tunnel for it.

Task 1 account-linking verification is complete. Atharv confirmed removal of the temporary HTTPS URL from Clerk Development. The local resource for Task 2 is `http://localhost:8000/mcp`. Remove `whoami` before the pilot release.
