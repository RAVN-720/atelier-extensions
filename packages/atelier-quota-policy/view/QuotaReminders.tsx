import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { QuotaProperties } from './QuotaProperties'
import { useCallback, useRef, useState } from 'react'
import { useRefreshResource } from './useRefreshResource'
import { quotaSettingsPatch, validateQuotaSettings } from '../src/shared/quota'
import type { QuotaSettings } from '../src/shared/quota'
import type { ExternalViewBridge } from '../../../view-ui/bridge'
import { errorText, FirstRead, Notice } from './settings-parts'

/** Every change saves itself; the page keeps the last confirmed values. */
export function QuotaReminders({ client }: { client: Pick<ExternalViewBridge, 'call'> }) {
  useUiLocale()
  const read = useCallback(() => client.call('system.quotaSettings') as Promise<QuotaSettings>, [client])
  const { value, error, refresh, commit } = useRefreshResource(read, true, client)
  const [failed, setFailed] = useState<{ reason: string; retry: () => void } | null>(null)
  const sending = useRef(Promise.resolve())
  const [pending, setPending] = useState<Partial<QuotaSettings>>({})
  const save = (patch: Partial<QuotaSettings>) => {
    setPending(current => ({ ...current, ...patch }))
    sending.current = sending.current.then(async () => {
      try {
        const keys = Object.keys(patch) as Array<keyof QuotaSettings>
        const saved = await client.call('system.saveQuotaSettings', quotaSettingsPatch(validateQuotaSettings({ ...value!, ...patch }), keys), crypto.randomUUID()) as QuotaSettings
        commit(saved)
        setFailed(null)
      } catch (failure) { setFailed({ reason: errorText(failure), retry: () => save(patch) }) }
      finally { setPending(current => Object.fromEntries(Object.entries(current).filter(([key, item]) => patch[key as keyof QuotaSettings] !== item))) }
    })
  }
  if (!value) return error ? <Notice tone="bad" onRetry={refresh}>{msg`讀不到額度提醒：${error}`}</Notice> : <FirstRead label={uiText("額度提醒")}/>
  return <>
    {failed && <Notice tone="bad" onRetry={failed.retry}>{msg`額度提醒沒有存到：${failed.reason}`}</Notice>}
    <QuotaProperties value={{ ...value, ...pending }} save={save}/>
  </>
}
