# Web clients foundation

Platform and Portal are independent standalone Angular applications. They have
separate bootstrap, routing, build, test and Docker targets. Neither application
imports the other. Shared libraries are consumed through public entry points.

## Module boundaries

Application context folders own their presentation and application state.
`libs/nexa-api/src/lib/contexts` owns context-aligned contracts and adapters;
`libs/nexa-api/src/lib/queries` owns explicitly composed read projections.
Shared HTTP transport and ephemeral session handling live under `http`.
`libs/nexa-ui` owns reusable presentation primitives. Design-token JSON under
`tokens` generates the shared SCSS layers under `src/styles`.

The [context map](architecture/canonical-context-coverage.md) records the source
layout and its relationship to canonical architecture. Client module boundaries
do not create business authority.

## Browser security and transport

The API base is configured before Angular starts through runtime configuration
and `provideNexaHttp`. Production entrypoints accept `/api/v1` or a validated
absolute API URL. HTTPS is required except for HTTP loopback development origins;
credentials, queries, fragments, invalid ports and unsupported URL forms are rejected.
Development servers proxy `/api/v1` to the local API on port 8080.

Access tokens stay in memory. Refresh tokens remain in server-managed HttpOnly
cookies. The transport carries browser cookies for authentication operations and
an available Bearer token for authenticated API calls. Platform context listing
and selection use server contracts; Portal additionally validates the current
Buyer relationship before exposing protected Buyer routes. Role labels and route
guards do not grant authority.

Durable command retry state is isolated from credentials and session authority.
Context-bound commands preserve contract-required versions, ETags and idempotency
keys. Loading, empty, forbidden, stale, conflict and technical failure states
belong to the feature consuming the API. Retry-After is available only when the
API exposes it through CORS.

## Verification

Run `npm run validate:design` for generated-token parity and architecture checks,
`npm run build:all` for both libraries and applications, and `npm test` for unit
and runtime-security checks. `npm run test:e2e` requires the real local API stack
and configured test identities. See the root README for setup and runtime options.
These technical checks do not establish Product or system acceptance.
