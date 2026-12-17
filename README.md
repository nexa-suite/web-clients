# Nexa web clients

Angular workspace for the separate Platform workforce and Buyer Portal applications.
The workspace version is `1.0.0-rc.1`.

## Structure

- `apps/platform` and `apps/portal`: independent bootstrap, routes, tests, builds and Docker images.
- [Nexa Operations](apps/console/README.md) is the internal operator console. Its separate Docker image requires an individual client certificate and connects to the API through the operator proxy.
- `libs/nexa-api`: typed API contracts, context adapters and shared browser transport.
- `libs/nexa-ui`: shared UI components exposed through their public API.
- `tokens` and `src/styles`: design-token sources and generated runtime styles.
- `e2e`: browser integration checks against a real local API.

Application slices follow the canonical context vocabulary. The API owns business
rules, authorization and Tenant/Workspace scope. See [architecture](docs/architecture/canonical-context-coverage.md),
[foundation](docs/foundation.md) and [access recovery](docs/access-recovery.md).

## Local commands

Use the Node and npm versions declared in `package.json` and `.nvmrc`.

```sh
npm ci
npm run validate:design
npm run build:all
npm test
```

After building the shared packages, `npm run ng -- serve platform` serves Platform
on port 4200 and `npm run ng -- serve portal --port 4300` serves Portal on port 4300.
Both development servers proxy `/api/v1` to `http://127.0.0.1:8080`.
`docker compose up --build` runs the two web images on the same client ports.

`npm run test:e2e` requires the matching local API Compose stack and its ignored
`.env.local` configuration. The browser helper reads allowlisted identity values
from resolved Compose configuration and checks them against the running API
container. Credentials must not be committed or printed.

### Verify an API candidate

Automatic Web CI runs retain the captured API commit as the regression
baseline. Start the **Web clients CI** workflow manually with `api_sha` set
to the full commit SHA of the candidate in `nexa-suite/api`. The integration
job verifies the checkout and records the tested SHA in the run summary.
For a local worktree without a commit, use the disposable API fixture and the
Playwright suite appropriate to the changed contract.

### Verify a request from Buyer Flutter

Start the disposable HTTP fixture from the API repository. Use the directory
reported by that command as `NEXA_FIXTURE_DIR`. From `mobile-clients`, submit
the request with the real Buyer client against that fixture:

```sh
python3 scripts/run-buyer-local-api-tests.py \
  --disposable-fixture "$NEXA_FIXTURE_DIR/fixture.properties" \
  --request-id-output "$NEXA_FIXTURE_DIR/buyer-request-id"
```

With ports 4200 and 4300 available, run from this web workspace:

```sh
NEXA_WEB_DISPOSABLE_FIXTURE="$NEXA_FIXTURE_DIR/fixture.properties" npm run test:e2e
```

The two Angular apps use the same local API and start with a fresh compilation.
The browser check signs in as an
assigned Sales representative in Platform, refreshes the inbox, opens the exact
request, and checks that the Buyer can open it in Portal. The handoff file contains
the request ID. Stop the disposable API using the command it printed at startup.

### Verify recovery when order confirmations are lost

Start a clean disposable API with `--staging`. Set `NEXA_FIXTURE_DIR` to its
private state directory. With ports 4200 and 4300 free, run:

```sh
npm run build:shared
NEXA_WEB_DISPOSABLE_FIXTURE="$NEXA_FIXTURE_DIR/fixture.properties" \
  NEXA_WEB_DISPOSABLE_SUITE=web npm run test:e2e -- \
  e2e/platform/real-first-cycle-web.spec.mjs -g 'purchase request & conversion'
```

Both journeys change an unsaved quantity and check that Buyer cannot submit it.
The second forwards the real submission and conversion to the local API, then
drops each successful response before the browser sees it. Buyer and Sales
retry explicitly, with a page reload in Sales before retrying. Each retry must
use the original command key, return the same record and leave a single
confirmed order for that request in the Buyer order list. This
checks a lost acknowledgement in an open browser tab. It does not simulate
restarting a device. Stop the fixture after the run.

### Verify dispatch from Operations Flutter

Start the API fixture with `--dispatch`. Run the Operations Android disposable
check against its private `fixture.properties`, then run `npm run test:e2e` with
`NEXA_WEB_DISPOSABLE_FIXTURE` set to the same file. The dispatch fixture selects
the Platform-only check. It opens the specific delivery, refreshes the details,
and compares the displayed status and version with the current API response.

### Verify an order from purchase through delivery and payment

Start the disposable HTTP fixture with `--dispatch --split-dispatch` and
leave ports 4200 and 4300 available. Build the shared Angular libraries and
prepare the Buyer Flutter app's local packages before running the suite:

```sh
npm run build:shared
NEXA_WEB_DISPOSABLE_FIXTURE="$NEXA_FIXTURE_DIR/fixture.properties" \
  NEXA_WEB_DISPOSABLE_SUITE=fulfillment npm run test:e2e
```

The suite creates a credit order in Buyer Portal and confirms it in Sales.
Warehouse prepares it, Dispatch hands it over, and the Driver and Buyer Flutter
clients complete delivery against the same API. Buyer then reports a bank
transfer, Company Owner approves it, and Portal opens the receipt from Wallet,
downloads the PDF and verifies its checksum. A separate order verifies a partial delivery and
continuation. The Flutter probes run on the host with synthetic locations and
interrupted responses. Stop the fixture after the suite finishes.

### Verify personal Buyer addresses

Start the local API fixture and export `NEXA_WEB_DISPOSABLE_FIXTURE` with its
private `fixture.properties` path. Start Portal with the disposable proxy.

```sh
export NEXA_DISPOSABLE_WEB_API_ORIGIN="$(node -p "require('./tooling/playwright/disposable-fixture.cjs').disposableFixture().origin")"
npm run ng -- serve portal --host 127.0.0.1 --port 4300 --proxy-config tooling/http/disposable-api-proxy.conf.cjs
```

In a second terminal with the same fixture path, run
`node --test e2e/portal/personal-addresses.test.mjs`. Chromium supplies a
synthetic GPS point and checks creation, editing, default selection and removal
against PostgreSQL. The address book is under **My profile** and uses the local
API's membership-scoped personal address contract.

### Verify a credit sale and bank transfer

Start Platform on port 8000 and Portal on port 4300 with the disposable proxy
shown above. Point both apps and the test at the same fresh local fixture.

```sh
export NEXA_WEB_DISPOSABLE_FIXTURE="$NEXA_FIXTURE_DIR/fixture.properties"
node --test e2e/payments/bank-transfer.test.mjs
```

The test assigns a Buyer account to Sales, configures its limit, posts a credit
sale using 15-day terms and reports a bank transfer in Portal. A Company Owner
reconciles the transfer in Platform. The test checks the original Lima due date
from a browser in a different timezone, then verifies the settled balance,
restored credit and idempotent retry using synthetic data.

## Runtime configuration and security

Production containers accept `NEXA_PLATFORM_API_BASE_URL` or
`NEXA_PORTAL_API_BASE_URL`. Use `/api/v1`, an absolute HTTPS URL ending in
`/api/v1`, or an HTTP loopback URL for local development. The entrypoint validates
the URL before writing `runtime-config.js`. Static containers do not proxy API
requests; a gateway must route `/api/` or an explicit API origin must be supplied.
API CORS and cookie policies must allow the actual browser origin.

For a static host, run `npm run build:all` and use the same configuration
generator on each browser output:

```sh
: "${NEXA_STAGING_API_BASE_URL:?Set the HTTPS staging API URL}"
NEXA_WEB_SURFACE=PLATFORM NEXA_PLATFORM_API_BASE_URL="$NEXA_STAGING_API_BASE_URL" \
  sh ops/docker-entrypoint.d/40-runtime-config.sh dist/apps/platform/browser
NEXA_WEB_SURFACE=PORTAL NEXA_PORTAL_API_BASE_URL="$NEXA_STAGING_API_BASE_URL" \
  sh ops/docker-entrypoint.d/40-runtime-config.sh dist/apps/portal/browser
```

Set `NEXA_STAGING_API_BASE_URL` to the staging HTTPS API URL ending in
`/api/v1`. Publish each browser directory as its own SPA, serve
`/runtime-config.js` with `Cache-Control: no-store`, and configure relative
routes to serve `index.html`. Configure the production browser and API hosts
under the same site so the Secure SameSite=Strict session cookies can be sent.
Verify sign-in, reload, refresh and logout on the actual hosted origins.

Access tokens remain in memory; refresh tokens use server-managed HttpOnly
cookies. Route guards and role labels support presentation; server authorization
remains authoritative. Portal access also checks the current Buyer relationship.

Organization registration requires an authorized terms publication through
`REGISTRATION_TERMS_PUBLICATION`; its default keeps final submission unavailable.
Wallet checkout uses Stripe Payment Element; API-confirmed provider events remain
authoritative for wallet credit.

Source code and passing technical checks do not establish deployed availability,
Product acceptance or production readiness.
