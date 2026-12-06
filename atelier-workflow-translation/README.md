# Atelier Workflow Translation

Install this SDK 1.9 extension to generate translations of workflow, step and skill prompts on demand. The translation job policy, language retention, prompt and reply handling, and retry and daily limits live in this package. Atelier supplies the scoped translation cache, queue, and quota-aware model call.

The package is separate from prompt scoring. Workflow prompts still use the original text, and saved translations and word marks remain available if this extension is removed. Existing switches `ATELIER_PROMPT_SCORE=off` and `ATELIER_WORKFLOW_PROMPT_SCORE=off` still disable new translations.

Build with `npm run build` on Node 22.13 or later. Run `npm test` to test the installed entrypoint with offline model and storage fixtures.
