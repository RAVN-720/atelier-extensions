# atelier-owner-metrics

Owner metrics, scoring, work assessment and the analytics view for Atelier. Requires an Atelier SDK 1.17 host. Core keeps owner identity, chats, authorization, accepted request receipts, persisted metric rows and recovery; removing the package deletes no data.

The package owns policy and rendering. Metric judgments use the loader's package/version/content identity, cross-reload host leases and stale-continuation guards. Missing metric policy does not run scoring.

## Host data

- Owner days, quiet hours and day reports follow the host time zone (`context.timeZone()`). The view uses the browser's zone.
- Work points v2 compares each delivery with anchor tasks. A host supplies its own through a profile contribution (`contributes.profiles["atelier-owner-metrics"]`):

  ```json
  { "workPointAnchors": { "version": "anchors-1", "anchors": [{ "points": 1, "taskId": "…", "title": "…", "evidence": "…" }] } }
  ```

  Without one the package uses example anchors. The anchor `version` is part of `WORK_POINTS_VERSION`, so changing the anchors starts a new scoring version.

## Build and test

`npm run build` and `npm run build:view`, then `npm pack --ignore-scripts --offline`. The published package holds `index.cjs`, `dist/` and this README. Tests run from the source checkout with `ATELIER_CORE_ROOT` pointing at an Atelier core checkout.
