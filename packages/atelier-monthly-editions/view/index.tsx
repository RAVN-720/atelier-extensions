import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { EDITIONS, EDITION_STYLE_LABELS, editionStyle } from '../src/editions'
import './style.css'
declare const atelierView: { onState(fn: (state: { params: Record<string, string | null> }) => void): () => void; emit(name: string, value: unknown): void }
function Settings() {
  const [month, setMonth] = useState(new Date().getMonth()), [pinned, setPinned] = useState<number | null>(null)
  useEffect(() => atelierView.onState(({ params }) => { const value = Number(params.appearanceMonth); if (Number.isInteger(value) && value >= 0 && value < 12) setMonth(value); setPinned(params.appearancePinned ? Number(params.appearancePinned) : null) }), [])
  const select = (value: number | null) => { atelierView.emit('selectAppearance', value) }
  return <section className="appearance"><h2>{month + 1} 月 · {EDITIONS[month].name}</h2><p>目前樣式：{EDITION_STYLE_LABELS[editionStyle(month)]}。跟隨系統明暗與減少動態效果設定。</p>
    <label>外觀更新<select value={pinned === null ? 'auto' : 'keep'} onChange={event => select(event.target.value === 'auto' ? null : month)}><option value="auto">每月自動更換</option><option value="keep">保留目前外觀</option></select></label>
    <label>預覽與選擇月份（選擇後保留）<select value={month} onChange={event => select(Number(event.target.value))}>{EDITIONS.map((edition, index) => <option key={index} value={index}>{index + 1} 月 · {edition.name}</option>)}</select></label>
    <div><button onClick={() => select((month + 1) % 12)}>預覽下一版</button><button onClick={() => select((month + 1 + Math.floor(Math.random() * 11)) % 12)}>隨機換裝</button></div>
  </section>
}
createRoot(document.getElementById('root')!).render(<Settings/>)
