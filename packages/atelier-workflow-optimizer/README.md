# Atelier Workflow Optimizer

This SDK 1.15 extension generates proposals for workflow, step and skill prompts from drafts, held decisions and scoring findings. It applies deterministic proposals directly and uses Atelier's scoped model callback for the items that need model text. The host owns actor permissions, model budgets and cancellation, saved proposal receipts, and application and undo transactions.

Install the package locally through Atelier's standard extension installer. Drafts, saved proposals and manual editing remain available when the extension is absent. The extension does not need a translation or scoring extension installed and can read saved translations through the host.

Build with `npm run build` on Node 22.13 or later; it uses only this package's devDependencies. The build emits backend declarations without type checking and a complete production/minified editor bundle. The extension repository checks every declared view asset against the host size limits when it stages and verifies the package. `npm test` runs the planner and model-protocol tests; `npm run test:view` runs the view tests against a core checkout (`ATELIER_CHECKOUT`).

The package retains independent planner/model-protocol and view test sources. Test execution and runtime validation are separate from this offline build.
