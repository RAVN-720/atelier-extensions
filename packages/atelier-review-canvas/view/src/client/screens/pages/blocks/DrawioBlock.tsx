import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Button, Pressable, Input } from '../../../../../../../../view-ui/Controls'
import { List, ListItem, PageHeader } from '../../../../../../../../view-ui/Layout'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Download, Info, Maximize2, Upload, X } from 'lucide-react'
import type { DrawioBlock } from '../../../../shared/page-blocks'
import { usePageFull } from '../page-full'
import { useBlocksEnv } from './blocks-env'
import { FailureLine } from './answer-blocks'
import type { DrawioPort, DrawioSession, PageEdits } from './page-edits'
import { drawioFrameSrc, drawioUrl } from './drawio-url'
import { downloadDrawio, expandedDrawio } from './drawio-file'
import { DrawioPreview } from './drawio-preview'
import { useTheme } from './use-theme'

type Send = (message: object) => void

/**
 * The bundled draw.io editor in a frame, speaking draw.io's JSON embed protocol: it asks for the file
 * (`init`), reports every change (`autosave`) and answers a merge (`merge`); Atelier's script in the
 * bundle adds `atelier-escape`, Esc pressed in the editor with nothing of its own open. Messages are
 * handled in the order they came, since a compressed file is expanded before it is passed on.
 */
function DrawioFrame({ url, blockId, edits, port, sender, title, onEscape }: { url: string; blockId: string; edits: PageEdits; port: DrawioPort; sender: { current: Send | null }; title: string; onEscape?: () => void }) {
  useUiLocale()
  const frame = useRef<HTMLIFrameElement>(null)
  const src = drawioFrameSrc(url, useTheme() === 'dark')
  const escape = useRef(onEscape)
  escape.current = onEscape
  useEffect(() => {
    // This view runs in a sandbox without an origin of its own, so the editor's origin reads as opaque
    // whatever the bundle's address: no target origin can name it. Messages go to this frame's own
    // window only, and the frame can load nothing but the bundle (the view's frame-src).
    sender.current = message => frame.current?.contentWindow?.postMessage(JSON.stringify(message), '*')
    let queue = Promise.resolve()
    const onMessage = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow || typeof event.data !== 'string') return
      let message: { event?: string; xml?: unknown; error?: unknown }
      try { message = JSON.parse(event.data) } catch { return }
      // One message that fails to be handled does not stop the ones after it.
      queue = queue.then(async () => {
        if (message.event === 'init') await edits.drawioReady(blockId, port)
        else if (message.event === 'autosave' && typeof message.xml === 'string') {
          // A file that cannot be expanded still reaches the session, which keeps it and says it is not saved.
          const raw = message.xml
          edits.drawioAutosave(blockId, port, await expandedDrawio(raw).catch(() => raw))
        } else if (message.event === 'merge') edits.drawioMerged(blockId, port, !!message.error)
        else if (message.event === 'atelier-escape') escape.current?.()
      }).catch(error => edits.drawioBroken(blockId, port, error))
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage); sender.current = null }
  }, [src, blockId, edits, port, sender])
  return <iframe ref={frame} className="bk-drawio-frame" src={src} title={msg`${title}（draw.io 編輯器）`}/>
}

/**
 * The editor for one `drawio` block wherever it is shown (the page, a canvas card). One place per device
 * edits a diagram at a time: elsewhere it says so and offers to move the editing there. Without the
 * bundled editor (the phone) the diagram shows read-only. `claim` takes the editing over on opening (a
 * canvas card the person chose to edit).
 */
export function DrawioEditor({ edits, block, session, title, claim = false, onEscape }: { edits: PageEdits; block: DrawioBlock; session: DrawioSession; title: string; claim?: boolean; onEscape?: () => void }) {
  useUiLocale()
  const url = useSyncExternalStore(drawioUrl.subscribe, drawioUrl.get)
  const sender = useRef<Send | null>(null)
  const port = useMemo<DrawioPort>(() => ({
    load: xml => sender.current?.({ action: 'load', xml, autosave: 1 }),
    merge: xml => sender.current?.({ action: 'merge', xml })
  }), [])
  const elsewhere = !!session.holder && session.holder !== port
  useEffect(() => { if (url && claim) edits.attachDrawio(block.id, port, true) }, [url, claim, edits, block.id, port])
  useEffect(() => { if (url && !session.holder) edits.attachDrawio(block.id, port) })
  useEffect(() => () => edits.detachDrawio(block.id, port), [edits, block.id, port])
  if (!url) return <div className="bk-drawio-still"><DrawioPreview xml={session.xml} title={title}/></div>
  if (elsewhere) return <div className="bk-drawio-away">
    <p>{uiText("這張圖正在另一處編輯")}</p>
    <Button type="button" className="bk-small-btn" onClick={() => edits.attachDrawio(block.id, port, true)}>{uiText("在這裡編輯")}</Button>
  </div>
  return <DrawioFrame url={url} blockId={block.id} edits={edits} port={port} sender={sender} title={title} onEscape={onEscape}/>
}

/** What a newer version brought into the open editor: how many shapes, and what they were on request. */
export function DrawioUpdate({ session, onDismiss }: { session: DrawioSession; onDismiss: () => void }) {
  useUiLocale()
  const [open, setOpen] = useState(false)
  if (!session.update) return null
  return <div className="bk-drawio-update" role="status">
    <p><Info size={15} aria-hidden="true"/><span>{uiText("agent 剛更新了")} {session.update.count} {uiText("個圖形，")}{session.update.waiting ? uiText('上面的問題處理好後會併入編輯器') : uiText('已併入編輯器')}</span>
      {session.update.lines.length > 0 && <Pressable type="button" className="bk-drawio-more" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? uiText('收起') : uiText('查看')}</Pressable>}
      <Pressable type="button" className="bk-icon-btn bk-drawio-dismiss" aria-label={uiText("關閉通知")} onClick={onDismiss}><X size={15}/></Pressable></p>
    {open && <List>{session.update.lines.map((line, index) => <ListItem key={index}>{line}</ListItem>)}</List>}
  </div>
}

/** 已儲存 · 第 N 版, 儲存中… while the latest change is on its way, or 未儲存 when it could not be saved. */
export const savedText = (session: DrawioSession) => session.unsaved ? uiText('未儲存') : session.saving ? uiText('儲存中…') : msg`已儲存 · 第 ${session.rev} 版`

/**
 * Why the latest change is not saved, wherever the diagram is edited: the change stays on this device,
 * and the person can try again or go back to the saved file.
 */
export function DrawioStatus({ edits, blockId, session }: { edits: PageEdits; blockId: string; session: DrawioSession }) {
  useUiLocale()
  return <>
    {session.notice && <p className="bk-dg-notice" role="status">{session.notice}</p>}
    <FailureLine failure={session.failure}/>
    {session.unsaved && session.draft && <p className="bk-drawio-discard">
      <Button type="button" className="bk-small-btn" onClick={() => edits.discardDrawio(blockId)}>{uiText("改回上次存下的")}</Button>
    </p>}
  </>
}

/**
 * A draw.io diagram on a blocks page, edited in place in the bundled draw.io editor. Each change is saved
 * once it rests (`taskPage.edit`, merged with versions written meanwhile); 交給 agent tells the agent what
 * changed, and an agent's update is merged into the open editor without touching what the person is
 * changing. 匯入 / 匯出 .drawio read and write native files.
 */
export function DrawioBlockView({ block }: { block: DrawioBlock }) {
  useUiLocale()
  const { edits, rev } = useBlocksEnv()
  useSyncExternalStore(edits.subscribe, edits.getVersion)
  const session = edits.drawio(block, rev)
  const url = useSyncExternalStore(drawioUrl.subscribe, drawioUrl.get)
  const full = usePageFull()
  const title = block.title ?? uiText('draw.io 圖')
  const handover = edits.handover(block.id)
  const picker = useRef<HTMLInputElement>(null)
  const [importError, setImportError] = useState('')
  const choose = async (file: File | undefined) => {
    if (!file) return
    setImportError('')
    const xml = await file.text().then(expandedDrawio).catch(() => null)
    if (xml === null || !edits.importDrawio(block.id, xml)) setImportError(uiText('這不是能讀的 .drawio 檔'))
  }
  const actions: ReactNode = <>
    <span className="bk-drawio-saved" role="status">{savedText(session)}</span>
    {url && <>
      <Button type="button" className="bk-small-btn" onClick={() => picker.current?.click()}><Upload size={15} aria-hidden="true"/>{uiText("匯入 .drawio")}</Button>
      <Button type="button" className="bk-small-btn" onClick={() => downloadDrawio(session.xml, title)}><Download size={15} aria-hidden="true"/>{uiText("匯出 .drawio")}</Button>
      {!full.isOpen && <Button type="button" className="bk-small-btn" onClick={event => full.open(event.currentTarget)}><Maximize2 size={15} aria-hidden="true"/>{uiText("全螢幕")}</Button>}
    </>}
    {handover > 0 ? <>
      <span className="bk-dg-changes">{uiText("你改了")} {handover} {uiText("處")}</span>
      <Button type="button" className="bk-primary bk-small-btn" disabled={session.sending} onClick={() => void edits.sendEdits(block.id)}>{uiText("交給 agent")}</Button>
    </> : session.sent && <span className="bk-dg-sent" role="status">{uiText("已交給 agent")}</span>}
    {full.isOpen && <Pressable type="button" className="bk-icon-btn" aria-label={uiText("關閉全螢幕")} title={uiText("關閉全螢幕（Esc）")} onClick={full.close}><X size={18}/></Pressable>}
  </>
  // Full screen restyles this section in place: moving the frame elsewhere would reload the editor.
  return <section className="bk-diagram bk-drawio" data-editable={!!url || undefined} data-full={full.isOpen || undefined} aria-label={title}>
    <PageHeader className="bk-dg-head">
      <h3>{title}</h3>
      <span className="bk-dg-spacer"/>
      {actions}
      <Input ref={picker} type="file" accept=".drawio,.xml,application/xml,text/xml" hidden onChange={event => { void choose(event.target.files?.[0]); event.target.value = '' }}/>
    </PageHeader>
    {!url && <p className="bk-dg-hint">{uiText("這裡只能看；在電腦上的 Atelier 可以編輯這張圖。")}</p>}
    <DrawioUpdate session={session} onDismiss={() => edits.dismissDrawioUpdate(block.id)}/>
    {importError && <p className="bk-dg-notice" role="alert">{importError}</p>}
    <DrawioStatus edits={edits} blockId={block.id} session={session}/>
    <div className="bk-dg-stage bk-drawio-stage">
      <DrawioEditor edits={edits} block={block} session={session} title={title} onEscape={full.isOpen ? full.close : undefined}/>
    </div>
  </section>
}
