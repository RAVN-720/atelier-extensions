import { Button } from '../../../view-ui/Controls'
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { EDITIONS, EDITION_STYLE_LABELS, editionStyle } from '../src/editions'
import { SelectField } from '../../../view-ui/SelectField'
import './style.css'
declare const atelierView: { onState(fn: (state: { params: Record<string, string | null> }) => void): () => void; emit(name: string, value: unknown): void }
function Settings() {
  const [month, setMonth] = useState(new Date().getMonth()), [pinned, setPinned] = useState<number | null>(null)
  useEffect(() => atelierView.onState(({ params }) => { const value = Number(params.appearanceMonth); if (Number.isInteger(value) && value >= 0 && value < 12) setMonth(value); setPinned(params.appearancePinned ? Number(params.appearancePinned) : null) }), [])
  const select = (value: number | null) => { atelierView.emit('selectAppearance', value) }
  return <section className="appearance"><h2>{month + 1} 月 · {EDITIONS[month].name}</h2><p>目前樣式：{EDITION_STYLE_LABELS[editionStyle(month)]}。跟隨系統明暗與減少動態效果設定。</p>
    <SelectField label="外觀更新" value={pinned === null ? 'auto' : 'keep'}
      options={[{ value: 'auto', label: '每月自動更換' }, { value: 'keep', label: '保留目前外觀' }]}
      onChange={value => select(value === 'auto' ? null : month)}/>
    <SelectField label="選擇月份（選擇後保留）" value={String(month)} placement="top start"
      options={EDITIONS.map((edition, index) => ({ value: String(index), label: `${index + 1} 月 · ${edition.name}` }))}
      onChange={value => select(Number(value))}/>
    <div className="appearance-actions"><Button onClick={() => select((month + 1) % 12)}>預覽下一版</Button><Button onClick={() => select((month + 1 + Math.floor(Math.random() * 11)) % 12)}>隨機換裝</Button></div>
  </section>
}
createRoot(document.getElementById('root')!).render(<Settings/>)
