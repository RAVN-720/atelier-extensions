# Task Suggestions for Atelier

This package supplies automatic task suggestions for the mobile quick-entry
surface. It combines optional screenshot recognition, eligible host routing
and structured title, priority and deadline choices. The host supplies the
model and authorizes any selected project and workflow.

Build and package with `npm run build` and `npm pack --offline`. Install the
unpacked package with the local extension CLI. Auto-routing also uses the
`atelier-jev-routing` decision provider. Quick entry can create a plain task
when the app host reports that automatic routing is unavailable.
