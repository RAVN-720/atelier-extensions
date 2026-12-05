# Atelier Claude login

Interactive Claude account sign-in driver for Atelier extension API 1.6.0.
Install the package through Atelier's extension loader. It contributes the
`claude` account login driver.

The driver uses the host's Claude RPC session. It validates the authorization
page and OAuth state, accepts the page code or its callback address, and asks
the CLI for a new page after an explicit refusal. The host opens the CLI,
classifies its private errors, and handles local account state. The host
passes `null` for the default Claude account and the selected account's
directory for an added account.

Run the mocked protocol tests with `npm test`. Build a local archive with
`npm pack --offline`.
