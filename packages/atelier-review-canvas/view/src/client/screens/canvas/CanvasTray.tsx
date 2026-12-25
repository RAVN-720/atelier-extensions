import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { Drawer } from '../../../../../../../view-ui/Overlay'
import { useEffect, useId, useRef, useState } from 'react'
import type { CanvasDetail } from '../../../shared/contracts/canvas'
import type { CanvasStore } from '../../canvas/canvas-store'
import { CanvasEdits } from './CanvasEdits'
import { CanvasProposals } from './CanvasProposals'
import { useFocusInside } from './canvas-ui'

export function useCanvasTray() {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem('atelier.canvas.tray') === 'open' } catch { return false } })
  const change = (value: boolean) => { setOpen(value); try { localStorage.setItem('atelier.canvas.tray', value ? 'open' : 'closed') } catch { /* Device storage is optional. */ } }
  return [open, change] as const
}

export const canvasTrayContents = (detail: CanvasDetail, pageId?: string) => ({
  edits: detail.pageVersions ? detail.edits?.filter(edit => edit.pageId === pageId) ?? [] : [],
  proposals: detail.doc.proposals ?? [],
})

/** A constant-height summary; the expanded panel overlays the page without resizing it. */
export function CanvasTray({ store, detail, pageId, open, onOpen }: { store: CanvasStore; detail: CanvasDetail; pageId?: string; open: boolean; onOpen: (open: boolean) => void }) {
  useUiLocale()
  const id = useId(), button = useRef<HTMLButtonElement>(null)
  const { edits, proposals } = canvasTrayContents(detail, pageId)
  const pending = proposals.filter(proposal => !detail.selections?.some(choice => choice.proposalId === proposal.id && choice.rev === detail.canvas.rev))
  const fingerprint = `${detail.canvas.id}:${edits.map(edit => edit.id).join(',')}:${pending.map(proposal => `${detail.canvas.rev}/${proposal.id}`).join(',')}`
  const [seen, setSeen] = useState('')
  useEffect(() => { if (open) setSeen(fingerprint) }, [open, fingerprint])
  if (!edits.length && !proposals.length) return null
  const close = () => { onOpen(false); button.current?.focus({ preventScroll: true }) }
  return <section className="cv-tray" data-open={open || undefined} aria-label={uiText("畫布修改與提案")}>
    <div className="cv-tray-summary" data-unseen={seen !== fingerprint || undefined}>
      {!!edits.length && <span>{uiText("agent 改了這頁")}</span>}{!!pending.length && <span>{pending.length} {uiText("個提案待選")}</span>}
      {!pending.length && !!proposals.length && <span>{uiText("已選擇")} {proposals.length} {uiText("個提案")}</span>}
      <Pressable ref={button} type="button" className="cv-act" aria-expanded={open} aria-controls={id} onClick={() => onOpen(!open)}>{open ? uiText('收合') : uiText('展開')}</Pressable>
    </div>
    {open && <><Pressable type="button" className="cv-tray-scrim" tabIndex={-1} aria-label={uiText("收合畫布修改與提案")} onClick={close}/>
      <TrayPanel id={id} onClose={close}><CanvasEdits store={store} detail={detail} pageId={pageId}/><CanvasProposals store={store} detail={detail}/></TrayPanel></>}
  </section>
}
function TrayPanel({ id, onClose, children }: { id: string; onClose: () => void; children: React.ReactNode }) {
  useUiLocale()
  const root = useRef<HTMLDivElement>(null)
  useFocusInside(root)
  return <Drawer ref={root} id={id} aria-modal="true" aria-label={uiText("畫布修改與提案")} className="cv-tray-panel"><Pressable type="button" className="cv-act" onClick={onClose}>{uiText("收合")}</Pressable>{children}</Drawer>
}
