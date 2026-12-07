# mock-test-vendor

A provider plugin meant for **testing**, not production traffic.

Its `settings.baseUrl` points at `http://127.0.0.1:8787/v1` — nothing is
listening there until a test starts a mock HTTP server on that port (or you
override the port with `/accounts set mock-test-vendor baseUrl http://127.0.0.1:<port>/v1`
after a mock server is up).

## Why this exists

`/plugin install` + the `accounts` contribution point (see the root README)
means a REAL provider — not a stub, not a mock inside AMI's own test harness —
can be installed and driven through the full engine exactly the way a user's
own provider would be. That makes it possible to test AMI's provider/account
machinery (routing, extraBody, auth headers, quota display, …) against an
actual installed plugin instead of hand-rolling the bypass every time.

## Usage in a test

```js
import { startVendor } from "ami-ui/cli/test/_accounts-scenario"; // or any mock HTTP server

const vendor = await startVendor(); // listens on an ephemeral port
// install this bundle, then point it at the mock server's real port:
//   /plugin install providers/mock-test-vendor
//   /accounts set mock-test-vendor baseUrl http://127.0.0.1:<vendor.port>/v1
//   /accounts set mock-test-vendor apiKey test-key
// now a real chat turn goes through the REAL provider/account/extraBody
// pipeline and lands on your mock server, where you can assert on the
// request exactly as vendor.seen records it.
```

See `test/run.mjs` at the repo root for a working example that installs this
bundle and drives a turn through it.
