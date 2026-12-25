import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
/**
 * The "靈感" draw: a fixed pool of small chores the overlay rail offers now
 * and then. It is deliberately a constant table, not an agent call — the whole
 * point is that a nudge appears instantly and costs nothing, so it lives in
 * `shared` where both the renderer and the tests can read it.
 */

export type InspirationBandKey = 'quick' | 'short' | 'long' | 'body' | 'life'

export type InspirationBand = {
  key: InspirationBandKey
  /** How long the chores in this band take, shown on the result chip. */
  duration: string
  /** What kind of chore it is, shown after the duration on the chip. */
  kind: string
  /** One sentence under the title; the chores themselves carry no copy. */
  blurb: string
}

export type InspirationChore = {
  /** Stable id: `<band>-<index>`. Used to exclude what a round already drew. */
  id: string
  label: string
  band: InspirationBandKey
}

export const INSPIRATION_BANDS: Readonly<Record<InspirationBandKey, InspirationBand>> = {
  quick: { key: 'quick', get duration() { return uiText('2–5 分鐘') }, get kind() { return uiText('隨手') }, get blurb() { return uiText('兩三分鐘就能翻頁的一件小事，現在起身做掉最省力。') } },
  short: { key: 'short', get duration() { return uiText('5–15 分鐘') }, get kind() { return uiText('家事') }, get blurb() { return uiText('一段休息的長度，做完環境會明顯不一樣。') } },
  long: { key: 'long', get duration() { return uiText('15–30 分鐘') }, get kind() { return uiText('整頓') }, get blurb() { return uiText('需要一個完整區塊，但做完可以放著很久不用再碰。') } },
  body: { key: 'body', get duration() { return uiText('10–30 分鐘') }, get kind() { return uiText('身體') }, get blurb() { return uiText('離開椅子的一件事，讓身體先動起來。') } },
  life: { key: 'life', get duration() { return uiText('5–20 分鐘') }, get kind() { return uiText('人生被整理好') }, get blurb() { return uiText('一直記著卻沒動的那種事，處理掉就不用再記了。') } }
}

/** Band order is also the display order anywhere the pool is listed. */
export const INSPIRATION_BAND_ORDER: readonly InspirationBandKey[] = ['quick', 'short', 'long', 'body', 'life']

const POOL: Readonly<Record<InspirationBandKey, readonly string[]>> = {
  quick: [
    '整理桌面', '倒垃圾', '擦螢幕', '整理床鋪', '把地上的東西歸位',
    '換垃圾袋', '清洗水杯', '整理錢包', '刪手機截圖', '清掉瀏覽器分頁'
  ],
  short: [
    '掃地', '洗碗', '擦桌子', '整理洗手台', '清馬桶', '摺衣服',
    '整理一個抽屜', '整理冰箱一層', '澆植物', '換床單／枕套', '洗澡', '刮鬍子／簡單整理儀容'
  ],
  long: [
    '拖地', '洗衣服', '曬衣服', '完整整理桌面工作區', '清浴室', '吸塵',
    '整理衣櫃的一個區域', '整理電腦 Downloads', '清理桌面檔案', '備一頓簡單的餐'
  ],
  body: [
    '出去走 10 分鐘', '曬一下太陽', '伸展', '做 10–20 個深蹲', '洗熱水澡',
    '去便利商店買需要的東西', '散步順便丟垃圾', '20 push-ups', '20 仰臥起坐'
  ],
  life: [
    '繳一筆帳單', '回一封拖很久的訊息', '預約一件該預約的事', '把包裹拆掉並收好',
    '補充衛生紙／洗衣精', '把明天要穿的衣服準備好', '整理待辦清單並刪掉已經不重要的項目'
  ]
}

export const INSPIRATION_CHORES: readonly InspirationChore[] = INSPIRATION_BAND_ORDER.flatMap((band) =>
  POOL[band].map((label, index) => ({ id: `${band}-${index}`, get label() { return label === '20 push-ups' && getLocale() !== 'en' ? '做 20 下伏地挺身' : uiText(label) }, band }))
)

export function inspirationChoreById(id: string): InspirationChore | undefined {
  return INSPIRATION_CHORES.find((chore) => chore.id === id)
}

/**
 * Draw one chore uniformly from the pool, skipping what this round already
 * showed. Once every chore has been excluded the exclusion is dropped rather
 * than returning nothing — a re-roll must always produce a card.
 */
export function drawInspirationChore(
  random: () => number = Math.random,
  excludeIds: readonly string[] = []
): InspirationChore {
  const skip = new Set(excludeIds)
  const candidates = INSPIRATION_CHORES.filter((chore) => !skip.has(chore.id))
  const pool = candidates.length > 0 ? candidates : INSPIRATION_CHORES
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)))
  return pool[index]
}

/**
 * Labels for the spinning frames of the draw animation. They are only decor,
 * so a label may show up more than once on the reel — but never twice in a
 * row: the reel now brakes slowly enough for the last rows to be read one by
 * one, and two identical neighbours there look like the reel jammed rather
 * than turned. The rows are therefore built from the bottom up, each one
 * drawn against the row below it; pass the drawn chore's id as `followedBy`
 * so the last decoy differs from the result the reel stops on too.
 */
export function inspirationTicker(
  random: () => number = Math.random,
  count = 12,
  followedBy?: string
): InspirationChore[] {
  const rows: InspirationChore[] = []
  let below = followedBy
  for (let index = 0; index < count; index += 1) {
    const chore = drawInspirationChore(random, below === undefined ? [] : [below])
    rows.unshift(chore)
    below = chore.id
  }
  return rows
}
