import type { IncidentContext } from '@atelier-shared/incident-evidence'
/** Sanitized replay of all 14 production incidents on 2026-10-26.
 * Current capture times are supplied by the harness; historical provenance stays
 * in the command. No private report contents, credentials, host paths or IDs. */
export const incidentStormCases = [
  { name: '01 wrong backend search path', command: 'rg --files /repo/src/server', exitCode: 2, message: 'rg: /repo/src/server: No such file or directory (os error 2)', expected: 'needs_evidence' },
  { name: '02 agent waits for legitimate test owner', kind: 'agent', message: '另有任務正在占用桌面測試鎖，我會先暫停瀏覽器操作。', expected: 'none' },
  { name: '03 successful file list and expected negative tests', command: 'ls outputs; tail tests.log', exitCode: 0, message: 'outputs/fixture.html\n{"error":"This database has no fallback_model column yet"}\nTests 5090 passed', expected: 'none' },
  { name: '04 cooperative guard wait', command: 'agent-resource-guard run --simulator -- xcrun simctl list', exitCode: 75, message: 'RESOURCE BLOCKED: Another task holds simulator.lock. Do not poll or write a wait loop; report that the iOS Simulator is busy and stop, or retry once later.', expected: 'none' },
  { name: '05 historical environment report', command: 'cat outputs/old-report.md', exitCode: 0, message: 'Historical typecheck failed dependency resolution; pressure=2. Existing exact-SHA checks are historical evidence.', expected: 'none' },
  { name: '06 negative test stderr from successful tail', command: 'tail -4 tests.log', exitCode: 0, message: '{"error":"Set a primary model before adding a fallback model"}\nTASK_PAYLOAD_BENCHMARK {}', expected: 'none' },
  { name: '07 runtime HTTP 429', kind: 'error', message: 'exceeded retry limit, last status: 429 Too Many Requests', expected: 'candidate' },
  { name: '08 PR status plus normal lock wait', command: 'gh pr list; agent-resource-guard run --simulator -- xcrun simctl list', exitCode: 75, message: '[{"number":1,"state":"OPEN"}]\nRESOURCE BLOCKED: Another task holds simulator.lock. Do not poll or write a wait loop; report that the iOS Simulator is busy and stop, or retry once later.', expected: 'none' },
  { name: '09 repeated completed negative-test output', command: 'tail -5 tests-retry.log', exitCode: 0, message: '{"error":"Fallback model must differ from the primary model"}\nTASK_PAYLOAD_BENCHMARK {}', expected: 'none' },
  { name: '10 successful history and old update journal', command: 'python3 inspect-history.py', exitCode: 0, message: 'history shape list\nupdate {"phase":"completed","interruptions":[{"state":"needs_attention","error":"環境事件尚未解除"}]}', expected: 'none' },
  { name: '11 wrong daemon search path', command: 'rg export /repo/src/main/daemon/mobile-api.ts', exitCode: 2, message: 'rg: /repo/src/main/daemon/mobile-api.ts: No such file or directory (os error 2)', expected: 'needs_evidence' },
  { name: '12 old typecheck plus failed wildcard search', command: 'head -20 outputs/typecheck.log; rg schedule src/main/scripting*', exitCode: 1, message: '{"memory_free_percent":57,"memory_pressure":1}\nerror TS2307: Cannot find module \'@capacitor/core\'\nzsh:1: no matches found: src/main/scripting*', expected: 'needs_evidence' },
  { name: '13 agent narrative of chat rate limit', kind: 'agent', message: 'A 已收到回覆；B 訊息已接受，但模型執行遇到 429 Too Many Requests。', expected: 'needs_evidence' },
  { name: '14 repeated old dependency log', command: 'tail outputs/typecheck-before.log', exitCode: 1, message: "error TS2307: Cannot find module '@capacitor/core'", expected: 'needs_evidence' },
  { name: '15 queued simulator stage', command: 'agent-resource-guard run --simulator -- xcrun simctl list', exitCode: 75, message: 'RESOURCE QUEUED: the iOS Simulator is in use by another task. Atelier queued this stage (position 2). End your turn now: do not poll, sleep or write a wait loop. Atelier resumes this session when the Simulator is free; then rerun this command.', expected: 'none' }
] as const
export function replayContext(row: typeof incidentStormCases[number], now = Date.now()): IncidentContext {
  return { version: 1, sourceId: 'sanitized-replay', kind: 'kind' in row ? row.kind : 'command', command: 'command' in row ? row.command : null,
    cwd: '/isolated-worktree', runtime: 'codex', exitCode: 'exitCode' in row ? row.exitCode : null, observedAt: now, sourceStartedAt: now - 1000, executionId: row.name, recovered: false }
}
