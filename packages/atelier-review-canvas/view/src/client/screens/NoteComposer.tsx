import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Button } from '../../../../../../view-ui/Controls'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, Mic } from 'lucide-react'
import { TextArea } from '../../renderer/components/ui'
import { useComposerLayout } from './useComposerLayout'
import { bridge } from '../../../bridge'
import { useMentionAutocomplete } from '../owners/useMentionAutocomplete'
import { MentionPicker, mentionOptionId } from '../owners/MentionPicker'
import type { OwnerSummary } from '../../shared/contracts/owners'
import './note-composer.css'
export function NoteComposer({ value, onChange, onSubmit, onEscape, label, placeholder, sendLabel = uiText('加入意見'), before, after, autoFocus = false, disabled = false, canSubmit, className = '', dictation, onVoice, mentionOwners }: {
 client?: unknown; /** The same candidates and aliases as chat; omitted by ordinary note composers. */ mentionOwners?: OwnerSummary[]; value: string; onChange: (text: string) => void; onSubmit?: () => void; onEscape?: () => void; label: string; placeholder: string; sendLabel?: string; before?: ReactNode; after?: ReactNode; autoFocus?: boolean; disabled?: boolean; inactive?: boolean; canSubmit?: boolean; className?: string; dictation?: () => (text: string) => void; onVoice?: (busy: boolean) => void
}) {
  useUiLocale()
  const form = useRef<HTMLFormElement>(null), input = useRef<HTMLTextAreaElement>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const latest = useRef({ value, onChange }); latest.current = { value, onChange }
  useComposerLayout(form, input, value, false)
  const [caret, setCaret] = useState(value.length)
  const menuId = useId()
  const mention = useMentionAutocomplete({ text: value, caret, owners: mentionOwners ?? [] })
  const chooseMention = (next: { text: string; caret: number }) => {
    onChange(next.text); setCaret(next.caret)
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(next.caret, next.caret) })
  }
  useEffect(() => { if (autoFocus) input.current?.focus({ preventScroll: true }) }, [autoFocus])
  const record = async () => {
    if (busy || disabled) return
    const sink = dictation?.(); setBusy(true); onVoice?.(true); setError('')
    try { const result = await bridge.dictate(); if (sink) sink(result.text); else latest.current.onChange([latest.current.value.trimEnd(), result.text].filter(Boolean).join(' ')) }
    catch (error) { setError(error instanceof Error ? error.message : uiText('錄音未完成。')) }
    finally { setBusy(false); onVoice?.(false) }
  }
  const ready = (canSubmit ?? !!value.trim()) && !busy && !disabled
  return <div className={`note-composer-wrap ${className}`}>
    {mention.open && <MentionPicker id={menuId} matches={mention.matches} active={mention.active} onHighlight={mention.highlight} onChoose={index => chooseMention(mention.choose(index))}/>}
    <form ref={form} className="mobile-chat-composer note-composer" onSelect={() => setCaret(input.current?.selectionStart ?? value.length)} onSubmit={event => { event.preventDefault(); if (ready) onSubmit?.() }}>
    {before}<TextArea ref={input} className="mobile-composer-input" aria-label={label} placeholder={placeholder} value={value} rows={1} isDisabled={disabled}
      onChange={next => { onChange(next); setCaret(input.current?.selectionStart ?? next.length) }}
      aria-autocomplete={mentionOwners ? 'list' : undefined} aria-expanded={mentionOwners ? mention.open : undefined}
      aria-controls={mention.open ? menuId : undefined} aria-activedescendant={mention.open ? mentionOptionId(menuId, mention.active) : undefined}
      onKeyDown={event => { const picked = mention.onKeyDown(event); if (picked.handled) { if (picked.next) chooseMention(picked.next); return }; if (event.nativeEvent.isComposing || event.keyCode === 229) return; if (event.key === 'Escape' && onEscape) { event.preventDefault(); event.stopPropagation(); onEscape() }; if (event.key === 'Enter' && !event.shiftKey && onSubmit) { event.preventDefault(); if (!event.repeat) form.current?.requestSubmit() } }}/>
    <div className="mobile-actions"><Button variant="icon" type="button" aria-label={uiText("語音輸入")} disabled={busy || disabled} onClick={() => void record()}><Mic size={20}/></Button>{onSubmit && <Button variant="icon" type="submit" aria-label={sendLabel} disabled={!ready}><ArrowUp size={20}/></Button>}</div>
  </form>{error && <p role="alert">{error}</p>}{after}</div>
}
