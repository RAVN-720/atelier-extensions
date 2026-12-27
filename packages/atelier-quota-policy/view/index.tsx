import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MobileQuotaPreferences } from './MobileQuotaPreferences'
import { QuotaReminders } from './QuotaReminders'
import { QuotaSprintControls } from './QuotaSprintControls'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { useRefreshResource } from './useRefreshResource'
import type { BudgetSnapshot, QuotaSprintMode, QuotaSprintProvider } from '../src/shared/quota'
import type { ExternalViewBridge, ViewState } from '../../../view-ui/bridge'
import './settings.css'
declare global { var atelierView: Omit<ExternalViewBridge, 'openExternal'> }
const view = globalThis.atelierView
function sprintSnapshot({ providers, accounts, sprintMode, sprintModes }: BudgetSnapshot) {
  return { sprintMode, sprintModes, providers: (accounts ?? providers).map(({ id, name, sprint }) => ({ id, name, sprint })) } as BudgetSnapshot
}
function Sprint({ state }: { state: ViewState }) {
  useUiLocale()
  const read = useCallback(() => (view.call('system.budget') as Promise<BudgetSnapshot>).then(sprintSnapshot), [])
  const { value, refresh, commit } = useRefreshResource(read, state.active)
  useEffect(() => { if (state.active) refresh() }, [state.revision, state.active, refresh])
  const choose = async (mode: QuotaSprintMode, provider: QuotaSprintProvider) => {
    const saved = await view.call('system.setQuotaSprint', { mode, provider }, crypto.randomUUID()) as BudgetSnapshot
    commit(sprintSnapshot(saved)); view.emit('changed')
  }
  return value ? <QuotaSprintControls snapshot={{ ...value, providers: value.accounts ?? value.providers }} scope={view} provider={state.params.provider === 'codex' || state.params.provider === 'claude' ? state.params.provider : undefined} onChange={choose}/>
    : <LoadingSkeleton label={uiText("額度")}/>
}
function App() {
  const [state, setState] = useState<ViewState>({ active: false, params: {} })
  useEffect(() => view.onState(setState), [])
  return state.params.panel === 'sprint' ? <Sprint state={state}/> : state.active ? state.params.panel === 'mobile-reminders' ? <MobileQuotaPreferences client={view}/> : <QuotaReminders client={view}/> : null
}
createRoot(document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))).render(<App/>)
