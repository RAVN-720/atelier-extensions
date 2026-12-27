# Legacy Timebox 1.2.23

Current hosts reject the package ID `atelier-timebox` and procedures under
`timebox.*` before loading the extension. Older hosts with daily planning
support still resolve it from this repository. The SDK range `^1.18.0` alone
does not indicate that a host supports daily planning.

Keep the seven published files byte-identical to dist commit
`81397dbd31597debbefd158e2f0b1054ff27440f`. This includes the original README,
whose developer instructions apply in the source checkout below.
The workspace build checks the daemon content hash over the packed files
and normalized manifest. The test mounts the old service with an in-memory
database. The standard distribution scan and verification still apply.

## Source and maintenance

The last complete, buildable source including Rust kernels, views, sample
data, schemas, catalogs, and regression tests lives in this repository at
`e2a96d954c2c05679d284cca71e3aa2ee350df90`. Restore the entire checkout so
shared UI, compiler tools, and dependency versions match.

```sh
git worktree add --detach ../timebox-1.2.23 e2a96d954c2c05679d284cca71e3aa2ee350df90
cd ../timebox-1.2.23
npm ci
npm run build -w atelier-timebox
npm test -w atelier-timebox
npm run test:view -w atelier-timebox
```

For a maintenance release, restore the original sources and tests before
editing, rebuild, and follow the normal version and publication checks.
Never patch compiled JavaScript or change the pinned hash to accept drift.
Retirement leaves historical calendars, plans and mobile receipts intact.
