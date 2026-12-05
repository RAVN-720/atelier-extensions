/** No reusable credentials, profile IDs, arbitrary JavaScript, URLs or process access cross this boundary. */
export interface WebsiteLoginSession {
  prepare(): Promise<void>
  inspect(): Promise<{ state: 'ready' | 'signed-in' | 'wrong-origin' | 'waiting' }>
  submit(): Promise<void>
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
export const websiteLoginDriver = {
  async run(session: WebsiteLoginSession): Promise<void> {
    await session.prepare()
    let state: Awaited<ReturnType<WebsiteLoginSession['inspect']>>['state'] = 'waiting'
    for (let attempt = 0; attempt < 30; attempt++) {
      state = (await session.inspect()).state
      if (state === 'ready') { await session.submit(); return }
      await wait(200)
    }
    // Submission is not authentication; the caller still performs its read-only check.
    if (state === 'signed-in') return
    throw new Error(state === 'wrong-origin' ? '網站跳到另一個 origin，帳密尚未填入；需要獨立授權該登入網站。' : '登入欄位尚未出現，帳密尚未填入。')
  }
}
export function activate(context: { features: { register(id: string, implementation: typeof websiteLoginDriver): void } }): void {
  context.features.register('website-login', websiteLoginDriver)
}
