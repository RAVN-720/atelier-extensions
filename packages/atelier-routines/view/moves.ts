import type { MoveId } from '../src/contracts/routines'

/** What each move the hologram demonstrates is called and how it is done (canvas 動作庫 v2). */
export interface MoveInfo {
  name: string
  /** In a list sentence: 「深蹲、伏地挺身、開合跳、棒式」. */
  short: string
  /** One line under the countdown while it is done. */
  cue: string
  muscles: string
}

export const MOVES: Record<MoveId, MoveInfo> = {
  squat: { name: '深蹲', short: '深蹲', cue: '臀部往後坐，膝蓋對齊腳尖', muscles: '大腿前側、臀部' },
  pushup: { name: '跪姿伏地挺身', short: '伏地挺身', cue: '膝蓋到頭一直線，胸口下到離地一個拳頭', muscles: '胸口、手臂後側' },
  jack: { name: '開合跳（無跳躍）', short: '開合跳', cue: '一腳往旁邊踏，雙手同時舉高，左右輪流', muscles: '肩膀、腿、心肺' },
  plank: { name: '棒式', short: '棒式', cue: '手肘在肩膀正下方，肚子收緊，臀部別翹', muscles: '核心、肩膀' },
  march: { name: '原地踏步', short: '原地踏步', cue: '膝蓋抬到髖部高度，手臂前後擺', muscles: '髖部、核心' },
  armcircle: { name: '手臂畫圈', short: '手臂畫圈', cue: '雙手側平舉，小圈往前轉，肩膀放鬆', muscles: '肩膀' },
  catcow: { name: '貓牛式', short: '貓牛式', cue: '吐氣拱背、低頭；吸氣塌腰、抬頭，跟著呼吸慢慢做', muscles: '背部、核心' },
  hipcircle: { name: '轉髖', short: '轉髖', cue: '雙手扠腰，骨盆慢慢畫大圈，順逆各半', muscles: '髖部、下背' },
  quadstretch: { name: '大腿前側伸展', short: '大腿前側伸展', cue: '手抓腳背把腳跟拉向臀部，膝蓋併攏，左右各半', muscles: '大腿前側' },
  hamstretch: { name: '大腿後側伸展', short: '大腿後側伸展', cue: '前腳腳跟著地、膝蓋打直，背打直從髖部往前彎，左右各半', muscles: '大腿後側' },
  chestopener: { name: '胸口打開伸展', short: '胸口打開', cue: '雙手在背後交握，手臂打直往後下方拉，挺胸', muscles: '胸口、肩膀前側' }
}

/** A move id the client does not know yet still gets a name: its id. */
export function moveInfo(id: MoveId | string | null | undefined): MoveInfo {
  const known = id ? (MOVES as Record<string, MoveInfo | undefined>)[id] : undefined
  return known ?? { name: id ? String(id) : '動作', short: id ? String(id) : '動作', cue: '', muscles: '' }
}
