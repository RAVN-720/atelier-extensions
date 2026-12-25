import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MultilineInput, Pressable } from '../../view-ui/Controls'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import viewCatalog from './messages.compiled.json'
import { compiledMessages } from '../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { githubBoundary } from './serialize.cjs'

// Keep the native textarea for selection, copy, IME and mobile keyboards. Its
// mirror paints only the chips and gives the menu a real, wrapping @ to follow.
export function DraftText({ d, at, anchor }) {
  if (!d.mentionPlatform) return d.parts ? d.parts.map((p, i) => p.mention ? <mark key={i} className="mention">{p.text}</mark> : p.text) : d.text
  const parts = []
  let pos = 0
  function plain(end) {
    if (pos <= at && at < end) {
      parts.push(d.text.slice(pos, at), <span key="anchor" ref={anchor}>@</span>)
      pos = at + 1
    }
    parts.push(d.text.slice(pos, end))
  }
  for (const m of d.mentions || []) {
    plain(m.start)
    parts.push(<mark key={m.start} className="mention" data-platform={d.mentionPlatform}>{m.label}</mark>)
    pos = m.end
  }
  plain(d.text.length)
  return parts
}

// Use the caret to disambiguate repeated names. Never infer an identity by
// looking up a label in the text, even when another chip has that same name.
function moveChips(d, value, caret) {
  if (!d.mentions?.length) return []
  const delta = value.length - d.text.length
  let start = 0, end = d.text.length
  while (end > 0 && end + delta > caret && d.text[end - 1] === value[end + delta - 1]) end--
  while (start < end && start < caret && d.text[start] === value[start]) start++
  while (end > start && end + delta > start && d.text[end - 1] === value[end + delta - 1]) end--
  return d.mentions.filter(m => m.end <= start || m.start >= end)
    .map(m => m.end <= start ? m : { ...m, start: m.start + delta, end: m.end + delta })
    .filter(m => value.slice(m.start, m.end) === m.label &&
      (d.mentionPlatform !== 'github' || githubBoundary(value, m.start, m.end)))
}

function trigger(el, mentions, platform) {
  const end = el.selectionEnd
  if (el.selectionStart !== end) return null
  const match = /(?:^|[^\w@./+%-])@([\p{L}\p{M}\p{N}_.-]{0,64})$/u.exec(el.value.slice(0, end))
  if (!match) return null
  const query = match[1], start = end - query.length - 1
  if (query.length > 64 || (platform === 'github' && !githubBoundary(el.value, start, end))) return null
  if (mentions?.some(m => start >= m.start && start < m.end)) return null
  return { start, end, query, value: el.value }
}

function usePeople(d, query, call) {
  const [result, setResult] = useState(null), [attempt, retry] = useState(0)
  const { revision } = d.ref
  const key = query == null ? null : JSON.stringify([d.key, d.projectId, d.target, d.mentionPlatform, query])
  useEffect(() => {
    // Reopening a query is a new lookup. A changed connection may now own
    // the draft. Keep confirmed results only during a same-query refresh.
    setResult(old => old?.key === key ? old : null)
    if (!key) return
    let current = true
    const timer = setTimeout(async () => {
      try {
        const { people } = await call('mentions', { origin: d.origin, id: d.id, revision, query })
        if (!Array.isArray(people)) throw Error()
        if (current) setResult({ key, revision, people })
      } catch {
        if (current) setResult(old => ({ key, people: old?.key === key ? old.people : undefined, error: true }))
      }
    }, 160)
    return () => { clearTimeout(timer); current = false }
  }, [key, revision, attempt])
  const found = key && result?.key === key ? result : null
  return { found, ready: found?.revision === revision && !found?.error, retry: () => retry(n => n + 1) }
}

function PeopleMenu({ id, anchor, mobile, found, ready, retry, index, pick }) {
  const menu = useRef(null)
  useLayoutEffect(() => {
    const el = menu.current
    function place() {
      if (!anchor.current) return
      const rect = anchor.current.getBoundingClientRect(), view = window.visualViewport
      const top = view?.offsetTop || 0, bottom = top + (view?.height || window.innerHeight)
      const above = rect.top - top - 14, below = bottom - rect.bottom - 14
      // Fit the menu between the action groups on wide screens. Keep the
      // text above the caret readable and the approval button uncovered.
      const button = anchor.current.closest('.draft')?.querySelector('.split-send')
      const send = button?.getBoundingClientRect(), previous = button?.previousElementSibling?.getBoundingClientRect()
      const gap = send && previous && send.left - previous.right - 16
      const beside = gap >= 212 && rect.left >= previous.right - 50 && rect.left < send.right
      el.style.maxWidth = beside ? gap + 'px' : ''
      const left = beside ? Math.min(rect.left, send.left - el.offsetWidth - 8) : rect.left
      const up = above > below && below < Math.min(240, el.scrollHeight)
      el.style.maxHeight = Math.max(44, Math.min(240, up ? above : below)) + 'px'
      el.style.top = (up ? rect.top - el.offsetHeight - 6 : rect.bottom + 6) + 'px'
      el.style.left = Math.max(8, Math.min(left, window.innerWidth - el.offsetWidth - 8)) + 'px'
      el.style.visibility = rect.bottom < top || rect.top > bottom ? 'hidden' : ''
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    window.visualViewport?.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('resize', place)
    }
  }, [anchor, found])
  useLayoutEffect(() => {
    menu.current.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [index, found])
  const label = uiText('可標註的成員')
  const popup = <div className="mention-menu" ref={menu} data-part="mention-menu" onMouseDown={e => e.preventDefault()}>
    {!found && <LoadingSkeleton compact label={label}/>}
    {found?.error && <div role="alert">{uiText('無法查詢可標註的成員')} <Pressable tabIndex={-1} onClick={retry}>{uiText('重試')}</Pressable></div>}
    {found?.people?.length === 0 && !found.error && <div role="status">{uiText('找不到符合的成員')}</div>}
    <div role="listbox" id={id} aria-label={label}>
      {found?.people?.map((p, i) => <Pressable role="option" key={p.id} id={id+'-'+i} tabIndex={-1} aria-selected={index === i}
        aria-keyshortcuts={index === i ? "Enter Tab" : undefined} aria-disabled={!ready} onClick={() => pick(p)}>
        <span>{p.label}</span>{p.detail && <small>{p.detail}</small>}
        {!mobile && index === i && <kbd aria-hidden="true">↵</kbd>}
      </Pressable>)}
    </div>
  </div>
  // A modal's descendants stay in its top layer. Desktop panels clip popups.
  return mobile ? popup : createPortal(popup, document.body)
}

export function DraftInput({ field, mobile, d, change, busy, onBlur, call }) {
  const id = useId(), anchor = useRef(null), mirror = useRef(null), composing = useRef(false)
  const [request, search] = useState(null), [index, select] = useState(0)
  const target = d.mentionPlatform && request?.value === d.text ? request : null
  const { found, ready, retry } = usePeople(d, target?.query, call)
  const options = found?.people || []
  const active = Math.min(index, Math.max(0, options.length - 1))
  function update(el, mentions) {
    select(0)
    search(d.mentionPlatform && !composing.current ? trigger(el, mentions, d.mentionPlatform) : null)
  }
  function replace(start, end, person) {
    const el = field.current, label = person?.label || ''
    const insert = label + (person && (end === d.text.length || /[\w-]/.test(d.text[end])) ? ' ' : '')
    el.focus({ preventScroll: true })
    el.setRangeText(insert, start, end, 'end')
    const mentions = moveChips(d, el.value, el.selectionEnd)
    if (person) {
      mentions.push({ start, end: start + label.length, label, id: person.id, scope: person.scope })
      mentions.sort((a, b) => a.start - b.start)
    }
    change(el.value, mentions)
    search(null)
  }
  function pick(person) {
    const el = field.current
    if (busy || !target || !ready || composing.current || el.value !== target.value ||
        el.selectionStart !== target.end || el.selectionEnd !== target.end) return
    replace(target.start, target.end, person)
  }
  function keyDown(e) {
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
    const el = e.currentTarget
    if (!busy && el.selectionStart === el.selectionEnd && ['Backspace','Delete'].includes(e.key) && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const chip = d.mentions?.find(m => (e.key === 'Backspace' ? m.end : m.start) === el.selectionEnd)
      if (chip) { e.preventDefault(); replace(chip.start, chip.end); return }
    }
    if (!target || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'Escape') search(null)
    else if (found?.error && e.key === 'Enter') retry()
    else if (busy || !ready || !options.length) return
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') select((active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
    else if (e.key === 'Enter' || e.key === 'Tab') pick(options[active])
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  function syncScroll() {
    if (mirror.current) mirror.current.scrollTop = field.current.scrollTop
  }
  useLayoutEffect(syncScroll, [d.text, target])
  return <div className="body-edit" data-part="draft-input">
    {(target || d.mentions?.length > 0 || d.parts) && <div ref={mirror} className="body mentions" aria-hidden="true">
      <DraftText d={d} at={target?.start} anchor={anchor}/>{'\n'}
    </div>}
    <MultilineInput ref={field} className="body" aria-label={uiText('回覆草稿')} placeholder={uiText('輸入回覆')} value={d.text} readOnly={busy}
      aria-autocomplete={d.mentionPlatform ? 'list' : undefined} aria-controls={target ? id : undefined}
      aria-activedescendant={target && options.length ? id+'-'+active : undefined}
      onChange={e => {
        const el = e.currentTarget
        const mentions = d.mentionPlatform ? moveChips(d, el.value, el.selectionEnd) : undefined
        change(el.value, mentions)
        update(el, mentions)
      }}
      onKeyDown={keyDown} onScroll={syncScroll}
      onSelect={e => { if (target && (e.currentTarget.selectionStart !== target.end || e.currentTarget.selectionEnd !== target.end)) search(null) }}
      onCompositionStart={() => { composing.current = true; search(null) }}
      onCompositionEnd={e => { composing.current = false; update(e.currentTarget, d.mentions) }}
      onBlur={() => { search(null); onBlur?.() }}/>
    {target && <PeopleMenu id={id} anchor={anchor} mobile={mobile} found={found} ready={ready && !busy} retry={retry} index={active} pick={pick}/>}
  </div>
}
