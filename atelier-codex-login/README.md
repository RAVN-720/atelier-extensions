# Atelier Codex sign-in extension

Runs the device-code and browser-based Codex sign-in protocols. Requires Atelier
Extension API 1.6.0 and Node.js 18.19 or later.

## Build and install

```sh
npm test
npm pack --offline
```

The tests use a synthetic Codex RPC lease and disposable HTTP servers bound to
127.0.0.1. The package has no runtime dependencies.

On an Atelier host with Extension API 1.6, extract the archive into
`<dataDir>/extensions/atelier-codex-login/`. The daemon user must own the
directory and its files. Add `atelier-codex-login` to the enabled extensions
in `<dataDir>/extensions.json`, then restart the daemon.

## Host contract

The manifest declares `accountLoginDrivers: ["codex"]`. Activation registers
the driver through `context.accountLogins.registerDriver('codex', driver)`.
The driver's synchronous `start({ home, method }, events, services)` returns
a process with `submit(value)` and async `stop()`. The host owns the session
and the home. The only process capability this driver uses is
`services.openRpc(home, { onNotification, onEnd })`, which returns a lease with
async `request(method, params?, timeoutMs?)` and `stop()`. The host owns RPC
initialization, serialization, CLI environment and execution. It supplies
`services.LoginInputError(message, code)` so a rejected paste retains the
same input-error handling as other drivers.

The driver emits `events.page({ url, userCode }, refused?)` for a sign-in page,
`events.signedIn()` for a confirmed CLI sign-in, and `events.ended()` for
an interrupted attempt. A refused browser callback replaces the page and
marks it `wrong_code` or `failed`. An explicit stop cancels the active
RPC login and releases the process lease. A newer provider can reuse the
event surface and input-error constructor with its own scoped capability.
The host probes account identity, quota and model availability after sign-in.

A device flow displays the code for the external verification page. A web
flow only accepts an HTTP callback on `localhost` or `127.0.0.1` that matches
the issued port, path and OAuth state and contains a code. The request dials
127.0.0.1 directly and follows at most three redirects on the same loopback
port. The driver keeps no pasted address or code after delivery. It does not
open the browser or read account files.
