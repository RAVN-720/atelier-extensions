# Atelier Usage Analytics

This optional Atelier SDK 1.17 extension owns the usage ranking and hourly quota pacing calculations and dashboard for the desktop and mobile clients. The daemon supplies read-only range projections, provider account rules, quota gains, and the existing alarm receipt.

The `atelier-usage-analytics.panel` view reads ranking, pacing, and account labels through the sandbox bridge. Its chart and ranking retain confirmed values while the workspace refreshes. The only navigation events are `openTask` and `openChat`, which the workspace handles.

Both analytics RPC names keep their existing response shapes on a clean host. Ranking gives empty entries and pacing gives the requested hourly range with missing samples and zero recorded work. Installing the extension adds the view and restores the analytics against the same history.

With the package development dependencies available, run `npm run build` and `npm pack --offline --ignore-scripts`. The archive ships `index.cjs`, the built views in `dist/` and this README, with runtime and browser dependencies bundled. Install it on an Atelier host with SDK 1.17 or later.

Run the browser view tests with `npm run test:view`. To run the backend regression tests with temporary SQLite fixtures, use the Atelier checkout as the core root:

```sh
ATELIER_CORE_ROOT=<core checkout> npm test
```

Version 1.2 also provides `efficiency.tokens` and the `atelier-usage-analytics.efficiency`
view for desktop and phone. The report measures exact tokens, delivered work,
model mix, rework and coverage over the existing request and delivery ledgers.
The extension queries these read-only host sources. The daemon continues to
capture usage and delivery receipts independently so re-enabling the report
can read the same history.

Version 1.3 follows the core rename of the user's chat usage kind to `user_chat`; core moves stored request kinds on start.
