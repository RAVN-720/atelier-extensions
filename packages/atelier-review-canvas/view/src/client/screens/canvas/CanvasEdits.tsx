import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { canvasPageImageChange } from '../../../shared/canvas-doc'
import { useId, useState } from 'react'
import type { CanvasDetail, CanvasEdit, CanvasImage, CanvasPage } from '../../../shared/contracts/canvas'
import { LoadingSkeleton } from '../../../renderer/components/LoadingSkeleton'
import { textLang } from '../../../shared/stage-decision'
import type { CanvasStore } from '../../canvas/canvas-store'
import { useCanvasState } from '../../canvas/useCanvases'
import { useCanvasImage } from '../../canvas/canvas-images'

function editSummary({ before, after, restoredBy }: CanvasEdit) {
  if (restoredBy) return uiText('這次修改已還原')
  const images = canvasPageImageChange(before, after)
  if (images === 'none') return uiText('agent 已修改此頁')
  if (images === 'added') return uiText('agent 已在此頁新增圖片')
  if (images === 'removed') return uiText('agent 已移除此頁圖片')
  if (images === 'changed') return uiText('agent 已修改此頁，圖片有變更')
  const copy = (page: CanvasPage) => [page.reason, ...page.blocks.flatMap(({ label, text, provenance }) => [label, text, provenance].filter(Boolean))]
  if (JSON.stringify(copy(before)) !== JSON.stringify(copy(after))) return uiText('agent 已修改頁面文字，圖片內容未變')
  if (before.title !== after.title) return uiText('agent 已修改頁面標題，圖片內容未變')
  return uiText('agent 已修改此頁，圖片內容未變')
}

/** Read-only snapshots: a comparison never changes what page was seen or where a comment belongs. */
function SnapshotImage({ store, canvasId, image, label }: { store: CanvasStore; canvasId: string; image: CanvasImage; label: string }) {
  useUiLocale()
  const { src, failed, retry } = useCanvasImage(store.client, canvasId, image, 'full')
  return src ? <img src={src} alt={label}/> : failed ? <Pressable type="button" className="cv-act" onClick={retry}>{uiText("圖片讀取失敗，重試")}</Pressable> : <LoadingSkeleton label={label}/>
}
function Snapshot({ store, canvasId, page, label }: { store: CanvasStore; canvasId: string; page: CanvasPage; label: string }) {
  return <section aria-label={label}><h3>{label}</h3><h4 lang={textLang(page.title)}>{page.title}</h4>{page.reason && <p>{page.reason}</p>}
    {(page.sections ?? [page]).map(section => <div key={section.id}>{section !== page && <><h4>{section.title}</h4>{section.reason && <p>{section.reason}</p>}</>}{section.blocks.map(block => <div key={block.id}>
      {block.label && <b>{block.label}</b>}{block.provenance && <small>{block.provenance}</small>}{block.text && <p lang={textLang(block.text)}>{block.text}</p>}
      {block.image && <SnapshotImage store={store} canvasId={canvasId} image={block.image} label={`${label} ${block.label ?? page.title}`}/>}
    </div>)}</div>)}
  </section>
}
export function CanvasEdits({ store, detail, pageId, editIds }: { store: CanvasStore; detail: CanvasDetail; pageId?: string; editIds?: string[] }) {
  useUiLocale()
  const [expanded, setExpanded] = useState(false), [selected, setSelected] = useState<string | null>(null)
  const id = useId()
  const ops = useCanvasState(store, state => state.ops[detail.canvas.id])
  const pressing = useCanvasState(store, state => state.press.busy)
  const edits = detail.edits?.filter(edit => editIds ? editIds.includes(edit.id) : edit.pageId === pageId) ?? []
  if (!edits.length || !detail.pageVersions) return null
  const edit = edits.find(entry => entry.id === selected) ?? edits.at(-1)!
  const index = edits.indexOf(edit)
  const pending = ops?.find(op => op.kind === 'restoreEdit' && op.editId === edit.id)
  const version = detail.pageVersions[edit.pageId]
  const current = detail.doc.pages.find(page => page.id === edit.pageId)
  const canRestore = !!version && JSON.stringify(current) === JSON.stringify(edit.after)
  return <section className="cv-edits" aria-label={uiText("畫布修改紀錄")} onClick={event => event.stopPropagation()}>
    <div className="cv-edit-actions"><span>{editSummary(edit)}</span>
      <Pressable type="button" className="cv-act" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>{expanded ? uiText('收起對照') : uiText('看改前改後')}</Pressable>
      <Pressable type="button" className="cv-act" disabled={!!edit.restoredBy || !canRestore || !!pending || pressing} onClick={() => store.restoreEdit(detail.canvas.id, edit.id, version)}>{uiText("還原這次修改")}</Pressable>
    </div>
    {expanded && <div id={id} className="cv-comparison">
      {edits.length > 1 && <div className="cv-edit-actions" role="group" aria-label={uiText("修改紀錄")}>
        <Pressable type="button" className="cv-act" disabled={index === 0} onClick={() => setSelected(edits[index - 1].id)}>{uiText("上一次")}</Pressable>
        <span aria-live="polite">{uiText("第")} {index + 1} / {edits.length} {uiText("次修改")}{edit.restoredBy ? uiText('（已還原）') : ''}</span>
        <Pressable type="button" className="cv-act" disabled={index === edits.length - 1} onClick={() => setSelected(edits[index + 1].id)}>{uiText("下一次")}</Pressable>
      </div>}
      {!canRestore && !edit.restoredBy && <p>{uiText("這頁後來又有修改，請先還原較新的修改。")}</p>}
      <div className="cv-compare-pages"><Snapshot store={store} canvasId={detail.canvas.id} page={edit.before} label={uiText("修改前")}/><Snapshot store={store} canvasId={detail.canvas.id} page={edit.after} label={uiText("修改後")}/></div>
    </div>}
    {pending && <div className="cv-edit-actions"><p role={pending.state === 'failed' ? 'alert' : 'status'}>{pending.state === 'failed' ? pending.error || uiText('還原尚未確認送達。') : uiText('正在確認還原結果。')}</p>
      {pending.state === 'failed' && <><Pressable type="button" className="cv-act" onClick={() => store.retry(detail.canvas.id, pending.key)}>{uiText("重試")}</Pressable><Pressable type="button" className="cv-act" onClick={() => store.discard(detail.canvas.id, pending.key)}>{uiText("捨棄")}</Pressable></>}
    </div>}
  </section>
}
