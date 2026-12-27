# Workflow Optimization

Install this extension with Owner Automation 1.5 or later on Atelier API 1.37. The extension adds one workspace owner, `@workflow`, to review all active standard projects in the current workspace. Owner Automation handles the schedule. Project owners keep delivery and acceptance responsibility. Disabling this extension stops its reviews. The host keeps the owner history.

## Reviews

The first eligible review after 09:00 owner time compares two adjacent seven-day windows. Monday's review also checks repeated stage goals, matching schedule names and times, repeated instruction lines and growth in active stages. Daily checks surface repeated steps, unnecessary runs, acceptance problems, repeated decisions and dependencies waiting a day. Matching text is a reason to inspect the work. The owner can reuse the existing task, trigger and evidence, or propose a change in the original decision thread.

The inspection runs locally with the host's scoped workflow tools. A model turn is useful for changed findings or missing evidence. Quiet reviews and successful mechanical edits stay in the internal record. Briefs include aggregate counts and the highest-priority project details. If evidence is unavailable, the brief lists up to five affected projects with a short reason for each. Instruction text, stage goals and task outputs stay out of the brief.

## Measures and interpretation

- The stage denominator counts distinct tasks with completed, non-bypassed stages. Repeat visits count per task and node. A repeat may be a valid retest. No-op outcomes use the stage's declared output condition. Bypasses count separately.
- The delivery denominator counts completed tasks. Token use includes recorded completed attempts, including failures. Queue wait measures recorded time before execution. Cycle time runs from creation to completion. Missing denominators leave rates empty. Counts of reopened tasks and human decisions use the host's two-week task scope.
- Verified releases count distinct revisions per project using the project's delivery provider. A zero can mean missing verification. Compare it with completed tasks and inspect the underlying evidence.
- The host keeps action receipts. Inspection shows the latest active edit with its target, checkpoint and comparison, plus daily owner metric samples. Differences can reflect changes in task mix.

## Automatic changes

A scheduled inspection can archive up to five host-approved, finished, unused ticket copies per project. History stays available. Independently, it can remove one host-confirmed repeated instruction or, on Monday, a duplicate transition. The host checks eligibility again when applying each edit. A read-only inspection previews candidates. Schedule changes, shared workflow decisions and acceptance changes go to the responsible owner for review.

For active edits, the first complete week after the change is compared to the preceding week. Each needs at least five tasks with completed stages. A rise of at least 20 percentage points in tasks affected by failures or rejection, affecting at least two tasks, prompts automatic restoration. Two other regressions together also prompt restoration.

- Verified releases fall from at least two to zero, or task delivery drops by more than half from at least three.
- Repeat stages rise by at least 0.5 per task, or average wait grows by over 50% and exceeds 30 minutes.
- With at least three deliveries in both weeks, token use per delivery grows by over 50% from a positive baseline, or average cycle time grows by over 50% and exceeds two hours.

An inconclusive sample or regression holds further active edits while the receipt is in scope. A changed target can cause the host to decline restoration. The owner then receives the evidence for review. The host keeps a 28-day cooldown for restored targets.
