/**
 * What a window keeps on the device for one prompt: every unsent write and every
 * half-typed field under a key of its own, marked with the window that wrote it.
 * Windows never touch each other's keys; what a window that is gone left behind
 * is taken over by the next one that looks.
 */
export interface Windowed { id: string; /** The windows that are open now. */ alive: () => Promise<ReadonlySet<string>> }
export interface Kept { part: 'field' | 'op'; id: string; value: unknown }

const ROOT = 'atelier.workflow-prompt.unsent.v2', FIRST = 'atelier.workflow-prompt.unsent.v1', LOCK = 'atelier.workflow-prompt.window/'
import { drafts, draftOwner, aliveOwners, takeDrafts } from './drafts'
let own: Windowed | null = null
export function thisWindow(): Windowed { return own ??= { id: draftOwner(), alive: aliveOwners } }
export function forgetWindow(): void { own = null }

export class Shelf {
  private readonly prefix: string
  private readonly first: string
  constructor(url: string, target: string, readonly window: Windowed) {
    this.prefix = `${ROOT}/${encodeURIComponent(url)}/${encodeURIComponent(target)}/`
    this.first = `${FIRST}/${encodeURIComponent(url)}/${target}`
  }
  private set(key: string, value: string): void { try { drafts.setItem(key, value) } catch { /* it still waits in memory */ } }
  private remove(key: string): void { try { drafts.removeItem(key) } catch { /* nothing was kept */ } }
  put(part: Kept['part'], id: string, value: unknown): void { this.set(`${this.prefix}${this.window.id}/${part}/${id}`, JSON.stringify(value)) }
  drop(part: Kept['part'], id: string): void { this.remove(`${this.prefix}${this.window.id}/${part}/${id}`) }
  private keys(): string[] { try { return drafts.keys().filter(key => key?.startsWith(this.prefix)) } catch { return [] } }
  /** The text of a revision something kept is about. */
  putText(rev: number, text: string): void { this.set(`${this.prefix}text/${rev}`, text) }
  text(rev: number): string | null { try { return drafts.getItem(`${this.prefix}text/${rev}`) } catch { return null } }
  /** Texts nothing is about any more, in any window. */
  sweep(): void {
    const keys = this.keys(), texts = keys.filter(key => key.startsWith(`${this.prefix}text/`))
    if (texts.length < 2 && keys.length > texts.length) return
    const used = new Set(keys.flatMap(key => { if (texts.includes(key)) return []; try { return [(JSON.parse(drafts.getItem(key) ?? 'null') as { rev?: unknown } | null)?.rev] } catch { return [] } }))
    for (const key of texts) if (!used.has(Number(key.slice(key.lastIndexOf('/') + 1)))) this.remove(key)
  }
  /** What windows that are gone left here; from now on it is this window's. */
  async adopt(): Promise<Kept[]> {
    let taken: Record<string,string>
    if (this.window === own) taken = await takeDrafts(this.prefix)
    else {
      const alive = await this.window.alive(); taken = {}
      for (const key of this.keys()) {
        const [owner,part,id] = key.slice(this.prefix.length).split('/')
        if (owner === 'text' || alive.has(owner) || !id || (part !== 'field' && part !== 'op')) continue
        const raw=drafts.getItem(key);if(raw===null)continue
        const next=this.prefix+this.window.id+'/'+part+'/'+id
        drafts.setItem(next,raw);drafts.removeItem(key);taken[next]=raw
      }
    }
    return Object.entries(taken).flatMap(([key, raw]) => {
      const [,part,id] = key.slice(this.prefix.length).split('/')
      if ((part !== 'op' && part !== 'field') || !id) return []
      let value: unknown; try { value=JSON.parse(raw) } catch { value=undefined }
      return [{part,id,value}]
    })
  }
  /** What the first version of these pages kept, all under one key. */
  takeFirst(): { found: boolean; value: unknown } {
    try {
      const raw = drafts.getItem(this.first)
      if (raw === null) return { found: false, value: null }
      this.remove(this.first)
      try { return { found: true, value: JSON.parse(raw) } } catch { return { found: true, value: undefined } }
    } catch { return { found: false, value: null } }
  }
}
