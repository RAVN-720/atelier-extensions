import { policy } from '../../../tools/feature-host.mjs'
import moduleBytes from './policy.json'

const { step } = policy(moduleBytes)
const states = ['', 'ready', 'signed-in', 'wrong-origin']
export const websiteLoginDriver = {
  async run(session) {
    await session.prepare()
    for (let count = 1; ; count++) {
      const state = states.indexOf((await session.inspect()).state)
      const action = step(count, state, false)
      if (action === -1) { await session.submit(); return }
      await new Promise(resolve => setTimeout(resolve, action))
      switch (step(count, state, true)) {
        case 0: continue
        case -2: return
        case -3: throw new Error('網站跳到另一個 origin，帳密尚未填入；需要獨立授權該登入網站。')
        default: throw new Error('登入欄位尚未出現，帳密尚未填入。')
      }
    }
  }
}
export function activate(context) { context.features.register('website-login', websiteLoginDriver) }
