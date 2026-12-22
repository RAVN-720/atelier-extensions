import { msg, t as uiText, useLocale as useUiLocale } from '../messages'
import { Button } from '../../../view-ui/Controls'
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { EDITIONS, EDITION_STYLE_LABELS, editionStyle } from '../src/editions'
import { CalendarDays, Palette, Repeat2 } from 'lucide-react'
import { PropertyBar, PropertySelect, ReadSegment } from '../../../view-ui/Properties'
import './style.css'
declare const atelierView: { onState(fn: (state: { params: Record<string, string | null> }) => void): () => void; emit(name: string, value: unknown): void }
function Settings() {
  const locale = useUiLocale()
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long' })
  const [month, setMonth] = useState(new Date().getMonth()), [pinned, setPinned] = useState<number | null>(null)
  useEffect(() => atelierView.onState(({ params }) => { const value = Number(params.appearanceMonth); if (Number.isInteger(value) && value >= 0 && value < 12) setMonth(value); setPinned(params.appearancePinned ? Number(params.appearancePinned) : null) }), [])
  const select = (value: number | null) => { atelierView.emit('selectAppearance', value) }
  return <section className="appearance">
    <PropertyBar name={uiText("每月外觀")}>
      <PropertySelect name={uiText("外觀更新")} Icon={Repeat2} value={pinned === null ? 'auto' : 'keep'}
        options={[{ value: 'auto', label: uiText('每月自動更換') }, { value: 'keep', label: uiText('保留目前外觀') }]}
        onChange={value => select(value === 'auto' ? null : month)}/>
      <PropertySelect name={uiText("選擇月份（選擇後保留）")} Icon={CalendarDays} value={String(month)} placement="bottom start"
        options={EDITIONS.map((edition, index) => ({ value: String(index), label: locale === 'en' ? monthName.format(new Date(2000, index, 1)) + ' · ' + uiText(edition.name) : msg`${index + 1} 月 · ${edition.name}` }))}
        onChange={value => select(Number(value))}/>
      <ReadSegment name={uiText("目前樣式")} Icon={Palette} value={uiText(EDITION_STYLE_LABELS[editionStyle(month)])}/>
    </PropertyBar>
    <p>{uiText("選擇月份後會保留該外觀。明暗與減少動態效果跟隨系統。")}</p>
    <div className="appearance-actions"><Button onClick={() => select((month + 1) % 12)}>{uiText("預覽下一版")}</Button><Button onClick={() => select((month + 1 + Math.floor(Math.random() * 11)) % 12)}>{uiText("隨機換裝")}</Button></div>
  </section>
}
createRoot(document.getElementById('root')!).render(<Settings/>)
