# atelier-extensions

- Before designing an extension or adding a schedule, query or worker run, read Atelier's architecture rules: `gh api repos/RAVN-720/atelier/contents/ARCHITECTURE.md -H 'Accept: application/vnd.github.raw'`.
- Before submitting or merging a PR, run `npm ci`, `npm run build`, `npm run test:affected`, `npm run stage`, `npm run scan` and `npm run verify` from the repository root on the Mac mini. The scan runs the `dist.yml` check and shows the location and term number without the term. If the scan is unavailable, tell the reviewer in the submission notes. Merge only after it passes on the final commit.
- After building in a trusted checkout, run `npm run check:sql` before merging a version bump. See [SQL checks](docs/mac-mini-ci.md#sql-checks).
- Use fictional people, accounts, companies and directory names in fixtures, test data, examples and docs. For a hit, replace the matching data in the source and repeat the checks. Keep the allow list unchanged.
- For a package version increase, follow [Public repository](docs/mac-mini-ci.md#public-repository), verify the automatic publication and version on `dist`, and report the successful run URL.
- Apply the [extension view contract](docs/view-contract.md) to every contributed screen. Verify cached reopening, background reconciliation and phone-width controls before release.
