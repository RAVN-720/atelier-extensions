# atelier-design-mocks

Design mock proposals for Atelier tasks: an agent proposes one or more images per page, the user picks one in a form, and the pick becomes the page's current version that later stages build to.

The package registers the feature `design-mocks` and the task view `atelier-design-mocks.task-panel` (Atelier extension API 1.13). It holds the policy:

- validation and limits (PNG, JPEG, WebP; 10 MB per image, 8 per proposal, 64 rows per task), page and label rules;
- the choice form's HTML;
- candidate/current transitions, reconcile after an answer or withdrawal, the agent-facing outcome;
- the task panel list and revision, preview selection, and the stage prompt block.

## Host contract

Atelier's adapter (`src/main/design-mock-feature.ts`) calls `createDesignMockService(host)`. The host (`src/host.ts`) owns the tables, files, forms, stage capabilities and transactions, and exposes only:

`ValidationError`, `ready`, `transaction`, `mocks`, `countMocks`, `insertMock`, `deleteMocks`, `promoteMock`, `readMockFile`, `saveProposal`, `proposal`, `interaction`, `openProposalForm`, `cancelInteraction`, `stageOwner`, `decodeImage`, `shrinkImage`, `changed`.

The package never sees SQL, credentials or arbitrary paths; the host stores image bytes in its protected directory and returns the stored path.

The service provides `proposeDesign`, `setDesignMock`, `removeDesignPage`, `listDesignMocks`, `readDesignMockImage`, `designMocksPrompt`, `designProposalOutcome` and `reconcile`. Atelier keeps the procedures `agent.proposeDesign`, `agent.setDesign`, `agent.removeDesign`, `design.list` and `design.image` and routes them here.

## Task view

The view renders the 設計稿 section in the task detail slot `task.detail`. It declares only `design.list` and `design.image`, reads the list while the view is active and again when the host's `revision` or `params.taskId` changes, and draws thumbnails from `design.image` previews (PNG, JPEG, WebP). A thumbnail opens the host gallery through `atelierView.openMedia`, which reads full images through the same declared `design.image`; the view never receives file paths or credentials. With no task or no pages the view renders nothing.

## Without the package

Rows and files stay. `design.list` shows no pages, `design.image` and the agent commands report that the extension is not installed, and stage prompts have no design block. Deleting a task still removes its rows and files. Forms answered meanwhile settle on the first read after the package is installed again.

## Build and test

```sh
npm run build          # index.cjs and dist/design-mocks-view.{js,css}
npm test               # node:test with an in-memory node:sqlite host
npm run test:view      # vitest, view with a fake bridge
npm pack --ignore-scripts
```

Rust checks image counts, decoded dimensions, task limits and base64 form
budgets. The host retains decoding and approval. Rebuild the embedded rules
with `sh rust/build.sh` (Rust 1.91.1 and `wasm32-unknown-unknown`) before bundling.
