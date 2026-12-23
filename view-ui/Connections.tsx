import { getLocale, messages, useLocale as useUiLocale } from './i18n'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, CircleAlert, UserRound, UserRoundPlus } from 'lucide-react'
import { Button, Pressable } from './Controls'
import { PageHeader } from './Layout'
import { SettingsPage, SettingsSection } from './Settings'
import './connections.css'

const { t: uiText } = messages({
  '連線帳號': 'Connected accounts',
  '尚未連線': 'No accounts connected',
  '上次同步': 'Last synced',
  '返回': 'Back to ',
  '移除連線': 'Disconnect',
  '確認移除': 'Confirm removal'
})

export type ConnectionRow = {
  id: string
  name: string
  /** A short state such as 已連線 or 已暫停. */
  state?: string
  /** The state needs the person: shown in the error style. */
  attention?: boolean
  /** The destination project's name. */
  project?: string
  /** When the connection last synced, in ms. */
  synced?: number | null
  /** An error or blocker, kept visible on the row. */
  error?: string
}

/** Short local date and time, the same on every connection page. */
export const syncTime = (value: number | null | undefined) =>
  value
    ? new Date(value).toLocaleString(getLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    : ''

type Nav = { selected: string | null; expect: string[] | null; seen: string[]; returnTo: string | null }

const editable = (node: EventTarget | null) =>
  node instanceof Element && !!node.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="listbox"], [role="dialog"]')

/**
 * Which connection is open, kept inside the view. A refresh keeps it open; when it disappears the page returns to
 * the list, unless a single new connection took its place (an authorization that finished). After `expectNew()`,
 * the next connection that appears opens. Escape outside a field goes back.
 */
export function useConnectionNav(ids: string[]) {
  const [nav, setNav] = useState<Nav>({ selected: null, expect: null, seen: ids, returnTo: null })
  let current = nav
  if (ids.join('\n') !== nav.seen.join('\n')) {
    const fresh = ids.filter((id) => !nav.seen.includes(id))
    let { selected, expect } = nav
    const added = expect && ids.find((id) => !expect!.includes(id))
    if (added) [selected, expect] = [added, null]
    if (selected && !ids.includes(selected)) selected = fresh.length === 1 ? fresh[0] : null
    current = { ...nav, selected, expect, seen: ids }
    setNav(current)
  }
  const latest = useRef(ids)
  latest.current = ids
  const open = (id: string) => setNav((n) => ({ ...n, selected: id, expect: null, returnTo: id }))
  const back = () => setNav((n) => ({ ...n, selected: null, expect: null, returnTo: n.selected }))
  const expectNew = () => setNav((n) => ({ ...n, expect: latest.current }))
  const selected = current.selected
  useEffect(() => {
    if (!selected) return
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || editable(event.target)) return
      event.preventDefault()
      back()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [selected])
  return { selected, returnTo: current.returnTo, open, back, expectNew }
}

/** The outer level: the page title, one row per connection and the add action. */
export function ConnectionList({ title, rows, onOpen, add, focus, children, advanced, after }: {
  title: string
  rows: ConnectionRow[]
  onOpen: (id: string) => void
  /** The 新增連線 action. */
  add: ReactNode
  advanced?: ReactNode
  after?: ReactNode
  /** The row to focus when returning from its detail. */
  focus?: string | null
  /** Page-level alerts, above the list. */
  children?: ReactNode
}) {
  useUiLocale()
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (!focus) return
    const row = [...(list.current?.querySelectorAll<HTMLElement>('[data-part=connection-row]') ?? [])].find((node) => node.dataset.id === focus)
    row?.focus()
  }, [])
  return (
    <SettingsPage title={title} data-part="connection-list">
      {children}
      <SettingsSection title={uiText('連線帳號')} action={rows.length > 0 ? add : undefined}>
        {rows.length > 0 ? (
          <ul role="list" ref={list}>
            {rows.map((row) => (
              <li key={row.id}>
                <Pressable data-part="connection-row" data-id={row.id} onClick={() => onOpen(row.id)}>
                  <UserRound size={19} aria-hidden="true" />
                  <span data-part="connection-row-text">
                    <strong>{row.name}</strong>
                    {(row.project || row.synced) && (
                      <small>{[row.project, row.synced ? uiText('上次同步 ') + syncTime(row.synced) : ''].filter(Boolean).join(' · ')}</small>
                    )}
                    {row.error && <small data-tone="error">{row.error}</small>}
                  </span>
                  {row.state && <small data-part="connection-state" data-tone={row.attention ? 'error' : undefined}>{row.attention && <CircleAlert size={14} aria-hidden="true" />}{row.state}</small>}
                  <ChevronRight aria-hidden="true" size={18} />
                </Pressable>
              </li>
            ))}
          </ul>
        ) : (
          <div data-part="connection-empty">
            <span><UserRoundPlus size={18} aria-hidden="true" />{uiText('尚未連線')}</span>
            {add}
          </div>
        )}
        {advanced}
      </SettingsSection>
      {after}
    </SettingsPage>
  )
}

/** The inner level: back to the list, the connection's name, alerts first, its settings, removal last. */
export function ConnectionDetail({ title, name, state, attention, alerts, remove, onBack, children }: {
  /** The service heading when the account opens directly. */
  title: string
  name: string
  state?: ReactNode
  attention?: boolean
  /** Errors and blockers; kept on top. */
  alerts?: ReactNode
  remove?: ReactNode
  onBack?: () => void
  children?: ReactNode
}) {
  useUiLocale()
  const backButton = useRef<HTMLButtonElement>(null)
  useEffect(() => backButton.current?.focus(), [])
  return (
    <main data-part="connection-detail" data-settings-root="">
      <PageHeader>
        {onBack ? <Pressable ref={backButton} data-part="connection-back" aria-label={uiText('返回') + uiText('連線帳號')} onClick={onBack}>
          <ChevronLeft aria-hidden="true" size={18} />
          {uiText('連線帳號')}
        </Pressable> : <h1 data-settings-title="">{title}</h1>}
        <div data-part="account-identity">
          <UserRound size={19} aria-hidden="true" />
          {onBack ? <h1>{name}</h1> : <strong>{name}</strong>}
          {state && <small data-part="connection-state" data-tone={attention ? 'error' : undefined}>{state}</small>}
        </div>
      </PageHeader>
      {alerts}
      {children}
      {remove && <footer data-part="connection-remove">{remove}</footer>}
    </main>
  )
}

/** 移除連線 asks twice; the note says what goes and that it cannot be undone. */
export function RemoveConnection({ note, disabled, onRemove }: { note: ReactNode; disabled?: boolean; onRemove: () => void }) {
  useUiLocale()
  const [removing, confirm] = useState(false)
  const noteId = useId()
  return (
    <>
      <Button
        variant={removing ? 'danger' : 'secondary'}
        aria-describedby={noteId}
        disabled={disabled}
        onBlur={() => confirm(false)}
        onClick={() => (removing ? onRemove() : confirm(true))}
      >
        {removing ? uiText('確認移除') : uiText('移除連線')}
      </Button>
      <small id={noteId} role={removing ? 'status' : undefined}>{note}</small>
    </>
  )
}
