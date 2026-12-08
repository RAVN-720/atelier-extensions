// Fixture pages for the blocks view: every block type and every layout. Used by the view tests and view/preview.
import type { CanvasDetail, CanvasImage, CanvasSummary } from '../../../../shared/contracts/canvas'
import type { BlocksDoc, Img } from '../../../../shared/page-blocks'

const shot = (sha256: string, width = 1280, height = 800): CanvasImage => ({ sha256, mime: 'image/png', width, height, bytes: 1000 })
const img = (sha: string, caption?: string, label?: string, width?: number, height?: number): Img => ({ imagePath: `/tmp/${sha}.png`, caption, label, image: shot(sha, width, height) })

export const DIAGRAM_NODES = [
  { id: 'n1', shape: 'pill' as const, label: '開始' },
  { id: 'n2', shape: 'box' as const, label: 'Agent 執行步驟' },
  { id: 'n3', shape: 'box' as const, label: '寫頁面（page-put）' },
  { id: 'n4', shape: 'diamond' as const, label: '版本相符？' },
  { id: 'n5', shape: 'box' as const, label: '存成新版本' },
  { id: 'n6', shape: 'box' as const, label: '重新讀取並合併' },
  { id: 'n7', shape: 'box' as const, label: '使用者檢視頁面' },
  { id: 'n8', shape: 'diamond' as const, label: '有意見？' },
  { id: 'n9', shape: 'box' as const, label: '留言給 agent' },
  { id: 'n10', shape: 'pill' as const, label: '完成' }
]
export const DIAGRAM_EDGES = [
  { id: 'e1', from: 'n1', to: 'n2' }, { id: 'e2', from: 'n2', to: 'n3' }, { id: 'e3', from: 'n3', to: 'n4' },
  { id: 'e4', from: 'n4', to: 'n5', label: '是' }, { id: 'e5', from: 'n4', to: 'n6', label: '否' }, { id: 'e6', from: 'n6', to: 'n3' },
  { id: 'e7', from: 'n5', to: 'n7' }, { id: 'e8', from: 'n7', to: 'n8' }, { id: 'e9', from: 'n8', to: 'n9', label: '有' },
  { id: 'e10', from: 'n9', to: 'n2' }, { id: 'e11', from: 'n8', to: 'n10', label: '沒有' }
]

export const LONGFORM: BlocksDoc = { layout: 'longform', sections: [
  { id: 'summary', title: '摘要', blocks: [
    { type: 'heading', text: '流程圖畫法比較', lead: '同一份樣本用五種畫法各做六頁，下面是每種畫法 agent 要寫的東西，和做的人回報的限制。' },
    { type: 'callout', tone: 'conclusion', text: '用 C 自繪：主題只換 token，也能在 App 內直接改。' },
    { type: 'facts', items: [{ label: '做了什麼', value: '四種頁面、頁籤列、寬面板雙欄' }, { label: '結果', value: '已合併到 main' }, { label: '要注意', value: '頁面裡的留言要在對話裡講' }, { label: '交付物', value: '[docs/task-pages.md](https://example.com/task-pages)、頁面檢視、page-put 工具' }] },
    { type: 'text', markdown: '任務面板的固定分頁換成一排頁面。**對話**和**說明**固定，其餘由 agent 在步驟裡產生。\n\n- 頁面種類用 `kind` 欄位區分\n- 舊畫布不用搬' }
  ] },
  { id: 'five', title: '五種畫法', blocks: [
    { type: 'callout', tone: 'info', title: '讀法', text: 'A、B 是現成語法，C、E 是 Atelier 自己畫，D 是現在的手寫做法。' },
    { type: 'table', columns: [{ key: 'name', label: '' }, { key: 'theme', label: '主題換色' }, { key: 'lanes', label: '泳道' }, { key: 'cjk', label: '中文斷行' }, { key: 'live', label: 'App 內即時畫' }], rows: [
      { cells: { name: 'A Mermaid', theme: { mark: 'no', text: '自帶暗色' }, lanes: { mark: 'partial', text: 'beta＋後處理' }, cjk: { mark: 'no', text: '詞中斷行' }, live: { mark: 'yes' } } },
      { cells: { name: 'B D2', theme: { mark: 'partial' }, lanes: { mark: 'partial', text: '手改直角' }, cjk: { mark: 'partial' }, live: { mark: 'no' } } },
      { cells: { name: 'C 自繪', theme: { mark: 'yes', text: '只換 token' }, lanes: { mark: 'partial', text: '自己排欄' }, cjk: { mark: 'yes' }, live: { mark: 'yes' } } },
      { cells: { name: 'E 草圖', theme: { mark: 'yes' }, lanes: { mark: 'partial', text: '同 C' }, cjk: { mark: 'yes' }, live: { mark: 'yes' } } }
    ] },
    { type: 'quote', text: '顏色不重要，套用色票讓 extension 可以擴充就好。', source: '使用者 · 12/05 對話' },
    { type: 'list', items: ['對話、說明固定', '其餘頁面依建立順序', '有更新的頁籤加一個點'] },
    { type: 'list', ordered: true, items: ['agent 寫頁面', '你打開頁籤', '標記已讀'] }
  ] },
  { id: 'limits', title: '限制', blocks: [
    { type: 'callout', tone: 'warning', text: '手機上的 HTML 頁面不跑 script，要等原生橋接檢查子框架。' },
    { type: 'code', language: 'sh', text: 'node "$ATELIER_TASK_HELPER" page-put \'{"key":"summary","kind":"blocks","blocksPath":"/tmp/page.json"}\'' },
    { type: 'questions', items: ['頁面內留言要不要做在積木上（每個積木一個留言點）？', 'HTML 頁面要不要保留，還是全部改成積木？', '手機上哪些積木要換排法（矩陣、並排、看板）？'] }
  ] },
  { id: 'advice', title: '建議', blocks: [
    { type: 'options', items: [
      { title: 'A　Mermaid', pros: ['agent 最熟的語法', '時序圖原生就好看'], cons: ['泳道要後處理', '中文斷行壞'] },
      { title: 'C　自繪', pros: ['主題只換 token', '可以在 App 內改'], cons: ['渲染器約 1,080 行', '泳道自己排'], recommended: true },
      { title: 'E　草圖', pros: ['看得出還沒定案'], cons: ['排版問題同 C', '小轉折被線條蓋掉'] }
    ] },
    { id: 'pick', type: 'ask', question: '流程圖用哪一種畫法？', choices: [{ id: 'c', label: 'C 自繪，正式頁面用' }, { id: 'ce', label: 'C＋E：定案前草圖，定案後正式' }, { id: 'a', label: 'A Mermaid，先求快' }] }
  ] },
  { id: 'next', title: '下一步', blocks: [
    { id: 'todo', type: 'checklist', items: [{ id: 'i1', text: '看過比較頁', checked: true }, { id: 'i2', text: '在流程圖頁拖一次，看手感', checked: false }, { id: 'i3', text: '選一種畫法', checked: false }] },
    { type: 'links', items: [{ label: 'feat/task-pages 合併到 main', url: 'https://github.com/example/atelier/commit/f6a04489', meta: 'f6a04489' }, { label: 'docs/task-pages.md', meta: '文件' }] },
    { type: 'ext:demo/score', data: { score: 0.92, note: '由 demo 擴充畫的積木' } }
  ] }
] }

export const DASHBOARD: BlocksDoc = { layout: 'dashboard', sections: [
  { blocks: [
    { type: 'metrics', items: [{ label: 'daemon 記憶體', value: 154, unit: 'MB' }, { label: '一般讀取', value: '<20', unit: 'ms' }, { label: 'task.list', value: 51, unit: 'ms', note: 'p95' }, { label: '截圖差異', value: 0, unit: '/ 216' }] },
    { type: 'delta', span: 8, label: '提問率', before: { label: '精簡 context 前', value: 0.09 }, after: { label: '精簡 context 後', value: 0.188 }, change: '+109%', good: false },
    { type: 'share', span: 4, label: '步驟目標裡點名 skill', value: 3, total: 80, unit: '步' },
    { type: 'bars', span: 6, title: '盲測通過題數（共 26 題）', max: 26, items: [{ label: '新寫法', value: 21 }, { label: '原寫法', value: 20 }, { label: '只用規則', value: 14 }] },
    { type: 'line', span: 6, title: '每日完成與退回', x: ['一', '二', '三', '四', '五', '六', '日'], series: [{ name: '完成任務', values: [5, 7, 6, 10, 9, 12, 13] }, { name: '退回', values: [2, 3, 1, 3, 2, 2, 1] }, { name: '新開', values: [6, 6, 8, 7, 9, 8, 10] }] }
  ] },
  { title: '驗證', blocks: [
    { type: 'table', span: 8, columns: [{ key: 'result', label: '結果' }, { key: 'case', label: '案例' }, { key: 'evidence', label: '證據' }], rows: [
      { group: '寬面板' },
      { cells: { result: { status: 'pass' }, case: '對話固定在左欄', evidence: '2 張截圖' } },
      { cells: { result: { status: 'pass' }, case: '頁籤太多時橫向捲動，選中的頁籤留在可見範圍', evidence: '1 張截圖' } },
      { group: '手機' },
      { cells: { result: { status: 'fail' }, case: '手機打開 HTML 頁面，script 不該執行', evidence: '紀錄 · 1 張截圖' } },
      { cells: { result: { status: 'skip' }, case: '頁面超過 30 個', evidence: '—' } },
      { cells: { result: { status: 'info' }, case: '月份樣式切換', evidence: '待看' } }
    ] },
    { type: 'questions', span: 4, items: ['頁面內留言掛在積木上？', 'HTML 頁面還要不要？', '手機上哪些積木換排法？'] },
    { type: 'stepper', steps: [{ label: '撰寫', state: 'done' }, { label: 'Review', state: 'done' }, { label: '等你決定', state: 'current' }, { label: 'Merge', state: 'todo' }, { label: 'Deploy Watch', state: 'todo' }] },
    { type: 'timeline', span: 6, items: [{ when: '12/02', title: '擴充遷移在 Mac mini 做完', text: '只在 mini 上' }, { when: '12/04', title: '主題擴充規格', text: 'token 主題＋外觀層，分 T0–T4' }, { when: '12/05', title: 'T0 上線', text: '216 張截圖 0 差異', state: 'done' }, { when: '下一步', title: 'T1', state: 'next' }] },
    { type: 'kanban', span: 6, columns: [{ title: '待做', cards: ['頁面裡留言', 'extension 頁面檢視'] }, { title: '進行中', cards: ['手機跑 HTML script'] }, { title: '完成', cards: ['四種頁面'] }] },
    { type: 'gallery', images: [img('shot-wide', '寬面板'), img('shot-narrow', '窄面板'), img('shot-phone', '手機', undefined, 800, 1280), img('shot-dark', '深色')] }
  ] }
] }

export const SLIDES: BlocksDoc = { layout: 'slides', sections: [
  { title: '流程圖畫法比較', blocks: [{ type: 'heading', text: '五種畫法，選一種', lead: '同一份樣本，各做六頁' }, { type: 'stepper', steps: [{ label: '比較', state: 'done' }, { label: '選擇', state: 'current' }, { label: '實作', state: 'todo' }] }] },
  { title: 'C　Atelier 自繪', blocks: [{ type: 'list', items: ['agent 只寫節點和連線', '深淺色、月份樣式只換 token', '代價：渲染器約 1,080 行'] }, { type: 'callout', tone: 'conclusion', text: '樣式由 Atelier 決定' }] },
  { title: '數字', blocks: [{ type: 'metrics', items: [{ label: '畫法', value: 5 }, { label: '每種的頁數', value: 6 }, { label: 'C 渲染器', value: 1080, unit: '行' }] }] },
  { title: '改之前／改之後', blocks: [{ type: 'compare', before: img('shot-before', undefined, '之前'), after: img('shot-after', undefined, '之後') }] },
  { title: '建議', blocks: [{ type: 'callout', tone: 'info', text: '先做 C，E 留作定案前的草圖樣式。' }] }
] }

export const COLUMNS: BlocksDoc = { layout: 'columns', columns: [{ id: 'a', title: 'A　Mermaid' }, { id: 'c', title: 'C　自繪' }, { id: 'e', title: 'E　草圖' }], rows: [
  { label: '泳道流程', cells: { a: { type: 'annotated', image: img('shot-lane-a'), pins: [{ x: 0.2, y: 0.3, text: '泳道標題' }, { x: 0.7, y: 0.6, text: '線條交叉', tone: 'warning' }] }, c: { type: 'gallery', images: [img('shot-lane-c', 'C 的泳道')] }, e: { type: 'gallery', images: [img('shot-lane-e', 'E 的泳道')] } } },
  { label: 'agent 寫', cells: { a: { type: 'text', markdown: 'Mermaid 文字' }, c: { type: 'text', markdown: 'JSON 圖（節點、連線、泳道、群組）' }, e: { type: 'text', markdown: 'JSON 圖，同 C' } } },
  { label: '限制', cells: { a: { type: 'text', markdown: '泳道用 beta 版圖型，要 150 行後處理；中文在詞中間斷行' }, c: { type: 'text', markdown: '排版引擎沒有泳道概念，要自己排欄再修線' }, e: { type: 'text', markdown: '排版問題同 C；手繪線條蓋掉小轉折' } } },
  { label: '強項', cells: { a: { type: 'list', items: ['時序圖原生就好看', 'agent 最熟'] }, c: { type: 'list', items: ['樣式完全由 Atelier 決定', '可在 App 內即時畫'] }, e: { type: 'list', items: ['看得出是還沒定案的草案'] } } }
] }

export const DIAGRAM_PAGE: BlocksDoc = { layout: 'longform', sections: [
  { title: '流程', blocks: [{ id: 'flow', type: 'diagram', title: '交付物頁面怎麼產生', nodes: DIAGRAM_NODES, edges: DIAGRAM_EDGES },
    { id: 'checks', type: 'checklist', items: [{ id: 'a', text: '看過流程圖', checked: false }] }] },
  { title: '證據', blocks: [
    { type: 'annotated', image: img('shot-annotated'), pins: [{ x: 0.12, y: 0.18, text: '頁籤列：有更新的頁面加點' }, { x: 0.55, y: 0.42, text: '頁面上方：版面與版本' }, { x: 0.3, y: 0.8, text: '這裡的文字被裁掉', tone: 'warning' }] },
    { type: 'compare', before: img('shot-before', '舊的固定分頁'), after: img('shot-after', '新的頁面列') }
  ] }
] }

/** A native draw.io file: two pages; shapes, a text and a connector on the first. */
export const DRAWIO_XML = '<mxfile host="atelier"><diagram id="pg-flow" name="流程"><mxGraphModel dx="800" dy="600" grid="1"><root>'
  + '<mxCell id="0"/><mxCell id="1" parent="0"/>'
  + '<mxCell id="start" value="開始" style="rounded=1;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>'
  + '<mxCell id="check" value="版本相符？" style="rhombus;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry x="240" y="30" width="120" height="80" as="geometry"/></mxCell>'
  + '<mxCell id="link" value="送出" style="endArrow=classic;" edge="1" parent="1" source="start" target="check"><mxGeometry relative="1" as="geometry"/></mxCell>'
  + '<mxCell id="note" value="由 agent 維護" style="text;" vertex="1" parent="1"><mxGeometry x="40" y="140" width="120" height="30" as="geometry"/></mxCell>'
  + '</root></mxGraphModel></diagram><diagram id="pg-arch" name="架構"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
  + '<mxCell id="db" value="資料庫" style="shape=cylinder3;" vertex="1" parent="1"><mxGeometry x="40" y="40" width="80" height="100" as="geometry"/></mxCell>'
  + '</root></mxGraphModel></diagram></mxfile>'
export const DRAWIO_PAGE: BlocksDoc = { layout: 'longform', sections: [
  { title: '架構', blocks: [{ id: 'arch', type: 'drawio', title: '送出流程', xml: DRAWIO_XML }] }
] }

export const FIXTURE_PAGES: { key: string; title: string; doc: BlocksDoc }[] = [
  { key: 'longform', title: '流程圖畫法比較', doc: LONGFORM },
  { key: 'dashboard', title: '量測儀表', doc: DASHBOARD },
  { key: 'slides', title: '簡報：選定畫法', doc: SLIDES },
  { key: 'columns', title: '並排比較', doc: COLUMNS },
  { key: 'diagram', title: '流程圖', doc: DIAGRAM_PAGE },
  { key: 'drawio', title: 'draw.io 圖', doc: DRAWIO_PAGE }
]

export function blocksSummary(id: string, title: string, rev = 3, over: Partial<CanvasSummary> = {}): CanvasSummary {
  return { id, hostKind: 'task', hostId: 'task', key: id, title, kind: 'blocks', rev, version: rev, pageCount: 0, thumbs: [], decisionVisitId: null, updatedAt: Date.UTC(2026, 11, 5, 6, 20), createdAt: 1,
    producer: { nodeId: 'n-spec', name: '規格' }, counts: { open: 0, sent: 0, done: 0, not_done: 0, verified: 0, reopened: 0, dropped: 0, unread: 0 }, ...over }
}
export function blocksDetail(canvas: CanvasSummary, blocks: BlocksDoc): CanvasDetail {
  return { canvas, doc: { pages: [], blocks }, revisions: [], threads: [], seen: { body: canvas.rev }, changedPages: [], revision: `r${canvas.rev}` }
}
