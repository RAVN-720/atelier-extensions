import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { msg } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../view-ui/Controls'
import { PageHeader } from '../../../../view-ui/Layout'
import type { ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import { staleness } from '../client/timebox-format'

/** 「等你 5 小時」 plain, 「等你 2 天」 light butter chip, 「擱置 4 天」 strong butter chip. `chipsOnly` hides the plain tone. */
export function StaleMark({ since, now, chipsOnly = false }: { since: number | null; now: number; chipsOnly?: boolean }) {
  if (since === null) return null
  const mark = staleness(since, now)
  if (mark.tone === 'plain' && chipsOnly) return null
  return <span className="tb-stale" data-tone={mark.tone}>{mark.label}</span>
}

/** Back arrow + title; `end` holds host chrome such as the overlay panel's close button. */
export function ScreenHeader({ title, backLabel, onBack, end }: { title: string; backLabel: string; onBack: () => void; end?: ReactNode }) {
  return <PageHeader className="tb-nav-head">
    <Pressable type="button" className="tb-icon-button tb-back" aria-label={backLabel} title={backLabel} onClick={onBack}><ChevronLeft size={22} aria-hidden="true"/></Pressable>
    <h1>{title}</h1>
    {end}
  </PageHeader>
}

/** Elapsed share of a block; `track` picks the plate it sits on. */
export function BlockProgress({ start, end, minute, track = 'tint' }: { start: number; end: number; minute: number; track?: 'tint' | 'surface' }) {
  useUiLocale()
  const total = Math.max(1, end - start)
  const elapsed = Math.min(total, Math.max(0, Math.floor(minute - start)))
  return <div className="tb-progress" data-track={track} role="img" aria-label={msg`已過 ${elapsed} 分，共 ${total} 分`}>
    <div style={{ width: `${Math.round(elapsed / total * 100)}%` }}/>
  </div>
}

/** Command refusal next to the control that sent it. */
export function CommandError({ error }: { error: string }) {
  return error ? <p className="tb-error" role="alert">{error}</p> : null
}
