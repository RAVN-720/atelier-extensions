export const isTyping = (target: EventTarget | null) => target instanceof Element && !!target.closest('textarea, input, select, [contenteditable="true"]')
export const isComposing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229

/** Let a composer's listbox receive its keys before the surrounding focus trap. */
export function isMentionOpen(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const field = target.closest('[aria-expanded="true"][aria-controls]')
  return !!field?.getAttribute('aria-controls')?.split(/\s+/).some(id => document.getElementById(id)?.getAttribute('role') === 'listbox')
}

/** Page arrows yield to text editing, composition and mention choices. */
export function arrowTurnsPage(event: KeyboardEvent): boolean {
  if (isComposing(event) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || isMentionOpen(event.target)) return false
  const target = event.target
  if (target instanceof Element && target.closest('[role="listbox"], [aria-expanded="true"]')) return false
  if (!isTyping(target)) return true
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    if (!target.value) return true
    if (target.selectionStart === null || target.selectionStart !== target.selectionEnd) return false
    return event.key === 'ArrowLeft' ? target.selectionStart === 0 : event.key === 'ArrowRight' && target.selectionEnd === target.value.length
  }
  return target instanceof HTMLElement && !!target.closest('[contenteditable="true"]') && !target.closest('[contenteditable="true"]')?.textContent
}

/** Keep Tab inside a full-screen surface. */
export function trapTab(event: KeyboardEvent, root: HTMLElement | null, step = event.shiftKey ? -1 : 1) {
  if (isMentionOpen(event.target)) return
  const controls = [...(root?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea:not(:disabled), a[href]') ?? [])].filter(control => !control.closest('[inert], [hidden], [tabindex="-1"]:not(.test-report-viewer)'))
  if (!controls.length) return
  event.preventDefault()
  const at = controls.indexOf(document.activeElement as HTMLElement)
  controls[at < 0 ? step < 0 ? controls.length - 1 : 0 : (at + step + controls.length) % controls.length]?.focus()
}
