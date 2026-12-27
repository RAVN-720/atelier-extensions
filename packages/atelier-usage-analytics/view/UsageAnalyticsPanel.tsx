import { useCallback, useEffect, useState } from 'react'
import type { ViewBridge, ViewState } from '../../../view-ui/bridge'
import type { ProviderAccountList } from './contracts'
import { QuotaPacing } from './QuotaPacing'
import { UsageRanking } from './UsageRanking'
import { useViewResource } from '../../../tools/view-reads/resource'
import './dashboard.css'

export function UsageAnalyticsPanel({ view }: { view: ViewBridge }) {
  const [state, setState] = useState<ViewState>({ active: false, params: {} })
  useEffect(() => view.onState(setState), [view])
  const { active, revision, params, theme } = state
  const readAccounts = useCallback(() => view.call('providerAccount.list').then(value => value as ProviderAccountList), [view])
  const { value: list, error: listError } = useViewResource(readAccounts, active, revision)
  return <main className="usage-analytics-panel" data-mode={params.mode ?? 'desktop'} data-theme={theme?.['--atelier-color-scheme'] === 'dark' ? 'dark' : undefined}>
    <QuotaPacing view={view} active={active} revision={revision} list={list} listError={listError}/>
    <UsageRanking view={view} active={active} revision={revision} list={list}
      openTask={id => view.emit('openTask', id)} openChat={id => view.emit('openChat', id)}/>
  </main>
}
