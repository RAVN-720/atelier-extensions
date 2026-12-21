# atelier-extensions

- Before submitting or merging a PR, run `npm ci`, `npm run build`, `npm test`, `npm run stage`, `npm run scan` and `npm run verify` from the repository root on the Mac mini. The scan runs the `dist.yml` check and shows the location and term number without the term. If the scan is unavailable, tell the reviewer in the submission notes. Merge only after it passes on the final commit.
- Use fictional people, accounts, companies and directory names in fixtures, test data, examples and docs. For a hit, replace the matching data in the source and repeat the checks. Keep the allow list unchanged.
- When a merge raises a package version, follow [Public repository](docs/mac-mini-ci.md#public-repository) before reporting delivery. Run the checks and `node tools/public-dist.mjs` on merged main in a clean Mac mini checkout, dispatch Public distribution with its `source` and `output`, wait for success, confirm the new version on `dist` and report the run URL.
