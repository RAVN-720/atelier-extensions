// The bundled draw.io editor runs in a frame jsdom cannot load. The view's tests put this stand-in behind a
// mounted frame: it answers the JSON embed protocol as draw.io does, as far as the page sees it.
import { act } from '@testing-library/react'
import { vi } from 'vitest'
import { mergeDrawio } from './src/shared/drawio-xml'

/**
 * draw.io in `frame`: it asks for the file (`tell({ event: 'init' })`), reports each change as the whole file,
 * and answers a merge by laying what changed from its last file onto what the person holds.
 */
export function fakeDrawio(frame: HTMLIFrameElement) {
  const win = frame.contentWindow!
  const editor = { told: [] as any[], held: '', from: '', failMerge: false }
  const say = (message: object) => window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message), source: win }))
  vi.spyOn(win, 'postMessage').mockImplementation(((data: string) => {
    const message = JSON.parse(data)
    editor.told.push(message)
    if (message.action === 'load') editor.held = editor.from = message.xml
    if (message.action === 'merge') setTimeout(() => {
      // A merge draw.io cannot apply leaves what the editor holds as it was.
      if (editor.failMerge) return say({ event: 'merge', error: 'merge failed' })
      // Unchanged since its last file, the editor takes the new one whole, also over the page's limits.
      editor.held = editor.held === editor.from ? message.xml : mergeDrawio(editor.from, editor.held, message.xml)
      editor.from = message.xml
      say({ event: 'merge' })
      say({ event: 'autosave', xml: editor.held })
    }, 0)
  }) as never)
  const tell = (message: object) => act(async () => { say(message); await new Promise(resolve => setTimeout(resolve, 0)) })
  return Object.assign(editor, {
    tell,
    loads: () => editor.told.filter(message => message.action === 'load'),
    /** The person changes the diagram; draw.io reports the whole file. */
    change: (from: string, to: string) => { editor.held = editor.held.replace(from, to); return tell({ event: 'autosave', xml: editor.held }) }
  })
}
