import { Button } from '../../../view-ui/Controls'
// This preview uses the actual sandbox view with a synthetic bridge.
import { useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ExternalViewBridge as ViewBridge } from '../../../view-ui/bridge'
import type { DiskCleanupRecord, DiskCleanupStatus } from './contracts'
import { DiskCleanupSettings } from './DiskCleanupSettings'

const at = Date.UTC(2026, 10, 3, 6, 5)
const row: DiskCleanupRecord = { id: 'open', kind: 'task', taskId: 'cleanup-open', triggeredAt: at, usedPercent: 93,
  availableBytes: 35e9, totalBytes: 500e9, status: 'open', outcome: null, finishedAt: null,
  freedBytes: null, finalUsedPercent: null, chatWait: null, chatFailed: false, simulated: false }
let status: DiskCleanupStatus = { enabled: true, thresholdPercent: 90,
  lastSample: { at, path: '/preview', totalBytes: 500e9, availableBytes: 35e9, usedPercent: 93 },
  records: [row,
    { ...row, id: 'notice', kind: 'notice', status: 'closed', outcome: 'nothing_freed', triggeredAt: at - 86400000 },
    { ...row, id: 'below', taskId: 'cleanup-below', status: 'closed', outcome: 'below_threshold', freedBytes: -0.55e9, finalUsedPercent: 81.5, triggeredAt: at - 86400000 },
    { ...row, id: 'nothing', status: 'closed', outcome: 'nothing_freed', freedBytes: 0, triggeredAt: at - 86400001 },
    { ...row, id: 'freed', taskId: 'cleanup-freed', status: 'closed', outcome: 'freed', freedBytes: 22.4e9, triggeredAt: at - 172800000 }
  ] }
const theme = new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light'
document.documentElement.dataset.theme = theme
document.documentElement.style.colorScheme = theme
if (theme === 'dark') for (const [key, value] of Object.entries({
  '--ink': '#eee', '--ink-2': '#ccc', '--ink-3': '#999', '--surface': '#262627', '--surface-hover': '#353536',
  '--hairline': '#404044', '--canvas-deep': '#363638', '--accent': '#9aafff', '--accent-tint': '#212a48'
})) document.documentElement.style.setProperty(key, value)

function Preview() {
  const [opened, setOpened] = useState<string | null>(null)
  const view = useMemo<ViewBridge>(() => ({
    onState(listener) { listener({ active: true, params: {} }); return () => {} },
    async call(path, input) {
      if (path === 'diskCleanup.saveSettings') status = { ...status, enabled: (input as { enabled: boolean }).enabled }
      else if (path !== 'diskCleanup.status') throw new Error(`Unsupported preview call: ${path}`)
      return status
    },
    emit(name, value) { if (name === 'openTask' && typeof value === 'string') setOpened(value) }
  }), [])
  return <main style={{ maxWidth: 430, margin: '0 auto', padding: 20 }}>
    {opened ? <><Button onClick={() => setOpened(null)}>返回設定</Button><h1>磁碟清理任務</h1><p>已開啟紀錄的任務。</p></>
      : <><h1>磁碟清理</h1><DiskCleanupSettings view={view}/></>}
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview/>)
