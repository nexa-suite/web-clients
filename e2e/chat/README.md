# Buyer Portal and Platform Sales messaging

Start a disposable API from the sibling `api` workspace with
`python3 scripts/disposable-http-fixture.py start`. Set
`NEXA_WEB_DISPOSABLE_FIXTURE` to the private `fixture.properties` path printed
by the runner. From the web workspace, set the proxy target in the shell
without printing the fixture contents.

```sh
export NEXA_WEB_DISPOSABLE_FIXTURE=/path/from/fixture/runner/fixture.properties
export NEXA_DISPOSABLE_WEB_API_ORIGIN="$(node -p 'require("./tooling/playwright/disposable-fixture.cjs").disposableFixture().origin')"
```

With web dependencies and Playwright Chromium installed, start Platform and
Portal in separate terminals with the same proxy environment.

```sh
npm run ng -- serve platform --configuration development --host 127.0.0.1 --port 8000 --proxy-config tooling/http/disposable-api-proxy.conf.cjs
npm run ng -- serve portal --configuration development --host 127.0.0.1 --port 4300 --proxy-config tooling/http/disposable-api-proxy.conf.cjs
```

Run the scenario with the private fixture path still set.

```sh
node --test e2e/chat/buyer-sales.test.mjs
```

The Company Owner assigns the fixture's Buyer account to Sales through the API.
Separate Chromium sessions sign in as Buyer and Sales, exchange unique text
messages through their respective interfaces and wait for delivery via HTTP
polling. A Buyer reload checks both persisted message IDs and their rendering.
The assignment can be repeated and each run adds two messages to the disposable
account. Stop the fixture with the command printed when it started.
