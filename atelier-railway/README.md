# Atelier Railway extension

Verifies post-merge Railway production deployments using the existing
deployment target ID `railway`. It runs inside the Atelier daemon through
Extension API 1.1.0.

## Build and test

Run with Node.js 22 or later and npm. The standalone tests use synthetic
GitHub, Railway and Git responses.

```sh
npm test
npm run test:pack
npm pack
```

The pack test creates a temporary npm archive and verifies that the unpacked
package declares and registers the Railway verifier. It needs no Atelier
checkout.

## Local installation

Extract the packed files into `<dataDir>/extensions/atelier-railway/`.
The directory and files must be owned by the daemon user without group or
world write access. Add `"atelier-railway"` to the existing `enabled` list
in `<dataDir>/extensions.json`, preserving the other entries. Restart
the daemon and check `/health.extensions`.

Use the same provider credentials and Railway CLI configured for the project
on the daemon host. The normal GitHub receipt check uses Atelier's project
context. Inactive or missing GitHub deployments require the Railway CLI to
look up the production service currently running.

## Deployment evidence

The verifier reads GitHub commit statuses and deployment receipts for the
published commit. A target binds by the status's exact service hostname or
an explicit identity. The newest matching production deployment must come
from Railway and match both the environment and its ID. The latest status
for that deployment controls whether the workflow can proceed, must wait,
or needs operator attention.

A GitHub `inactive` receipt can represent a superseded successful deploy.
The verifier requires that historical success and reads the matching Railway
service with `railway api`. Its single active deployment must match the
declared repository, project, service, production environment and branch,
and include the reviewed publication commit in its Git history. A newer
deployment that is still building can keep the same visit waiting. Railway
targets on non-default PR bases are blocked. Atelier owns request budgets,
the pending visit and completion receipts.

When the publication has neither a Railway commit status nor a Railway
deployment, the verifier uses the repository's Railway production history
to identify the service. It checks the single active deployment directly
with Railway, including the project, production environment, service,
repository, default branch and successful state. Git must prove that the
live commit descends from the publication. The live commit's Railway bot
status and production receipt must also confirm success for the same target.
The evidence keeps the original merge in `commit` and records the running
version in `liveCommit` and `liveDeployment`.

Partial or failing evidence on the original commit retains its existing
handling. For multi-repository publications, the original commit statuses
must still identify one repository before verification.
