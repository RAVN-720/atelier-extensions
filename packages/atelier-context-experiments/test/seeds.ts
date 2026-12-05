import type { SeedExperiment } from '../src/controller'

/** When the first seed's switches went live on the example host. */
export const SEED_LIVE_AT = Date.UTC(2026, 10, 16, 3, 0, 0)

/** An example host profile: six seeds over the host's switch constants, the first already live. */
export const SEED_PROFILE: { seedExperiments: SeedExperiment[] } = {
  seedExperiments: [
    {
      requestId: 'seed:lean-agent-context', slug: 'lean-agent-context', title: 'Lean CLI context for agent runs',
      hypothesis: 'Leaving personal plugins, MCP servers and skills out of agent runs cuts first-request input without hurting stage outcomes.',
      switch: ['CLAUDE_LEAN_CONTEXT_OFF_FILE', 'CODEX_LEAN_CONTEXT_OFF_FILE'], scope: 'all', primaryMetric: 'first_request_input',
      expectedEffect: 'Lower first-request input on every run', startedAt: SEED_LIVE_AT
    },
    {
      requestId: 'seed:stage-outputs-window', slug: 'stage-outputs-window', title: 'Stage previous-outputs window',
      hypothesis: 'Inlining only recent outputs shrinks stage prompts on multi-round tickets.',
      switch: ['STAGE_OUTPUTS_WINDOW_ON_FILE'], scope: 'stage', primaryMetric: 'first_request_input',
      expectedEffect: 'Lower first-request input on stage runs'
    },
    {
      requestId: 'seed:owner-ledger-summary', slug: 'owner-ledger-summary', title: 'Atelier Owner ledger summary',
      hypothesis: 'A per-turn ledger summary cuts the Atelier Owner turn context.',
      switch: ['OWNER_LEDGER_SUMMARY_ON_FILE'], scope: 'owner', filter: { ownerId: 'atelier' }, primaryMetric: 'first_request_input',
      expectedEffect: 'Lower first-request input on Atelier Owner turns'
    },
    {
      requestId: 'seed:listing-trims', slug: 'listing-trims', title: 'Trimmed connector and skill listings',
      hypothesis: 'Hiding unused connectors and skills cuts per-request input.',
      switch: ['CLAUDE_LINEAR_KEPT_ONLY_ON_FILE', 'CLAUDE_SKILLS_TRIM_ON_FILE', 'CODEX_SKILLS_TRIM_ON_FILE'], scope: 'all', primaryMetric: 'input_per_request',
      expectedEffect: 'Lower input per request'
    },
    {
      requestId: 'seed:memory-owners-only', slug: 'memory-owners-only', title: 'Claude auto-memory for owner runs only',
      hypothesis: 'Runs other than owners without auto-memory cut input without more failures.',
      switch: ['CLAUDE_MEMORY_OWNERS_ONLY_ON_FILE'], scope: 'all', primaryMetric: 'first_request_input',
      expectedEffect: 'Lower first-request input on non-owner Claude runs'
    },
    {
      requestId: 'seed:minimal-instructions', slug: 'minimal-instructions', title: 'Minimal agent instructions',
      hypothesis: 'Instruction layers that keep only contracts, facts and prohibitions cut fixed input.',
      switch: ['MINIMAL_INSTRUCTIONS_ON_FILE'], scope: 'all', primaryMetric: 'first_request_input',
      expectedEffect: 'Lower fixed instruction input'
    }
  ]
}
