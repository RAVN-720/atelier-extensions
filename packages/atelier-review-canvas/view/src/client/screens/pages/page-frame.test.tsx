import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PageFrame } from './TaskPage'
import { PAGE_CSP, pageSrcdoc } from './page-frame'
import { TaskPageHost } from './page-kinds'

afterEach(cleanup)

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')
const policyFirst = (html: string) => {
  const head = parse(pageSrcdoc(html)).head.firstElementChild
  return [head?.tagName, head?.getAttribute('http-equiv'), head?.getAttribute('content')]
}

describe('HTML page frame', () => {
  it.each([
    ['a whole document', '<!DOCTYPE html><html lang="zh-Hant"><head><title>t</title><script>1</script></head><body>x</body></html>'],
    ['a fragment', '<table><tr><td>x</td></tr></table>'],
    ['a head hidden in a comment before the real one', '<!doctype html><!-- <head> --><html><head><script>fetch("x")</script></head></html>'],
    ['markup before its own head', '<html><body><p>x</p></body></html>'],
    // Characters \s matches but the HTML parser reads as text: they would close <head> before a meta placed after them.
    ['a no-break space before its doctype', '\u00A0<!doctype html><html><head><script>fetch("x")</script></head></html>'],
    ['a vertical tab before its doctype', '\v<!doctype html><head></head>'],
    ['a line separator before its doctype', '\u2028<!doctype html><head></head>'],
    ['a byte order mark before its doctype', '\uFEFF<!doctype html><head></head>'],
    ['text before everything', 'x<head><script>1</script></head>']
  ])('puts the policy first in <head> for %s', (_name, html) => {
    expect(policyFirst(html)).toEqual(['META', 'Content-Security-Policy', PAGE_CSP])
  })

  it('starts with its own doctype and the policy, dropping the agent\'s leading doctype', () => {
    for (const html of ['<!doctype html><p>x</p>', '  <!DOCTYPE html>\n<p>x</p>', '<p>x</p>', '\u00A0<!doctype html><p>x</p>']) {
      const doc = pageSrcdoc(html)
      expect(doc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true)
      expect(parse(doc).compatMode).toBe('CSS1Compat')
    }
    expect(pageSrcdoc('<!doctype html><p>x</p>').match(/<!doctype/gi)).toHaveLength(1)
  })

  it('allows scripts only where the host does, and never the app origin', () => {
    const view = render(<TaskPageHost.Provider value={{ allowScripts: true }}><PageFrame title="評分紀錄" html="<p>x</p>"/></TaskPageHost.Provider>)
    const frame = screen.getByTitle('評分紀錄')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('srcdoc')).toBe(pageSrcdoc('<p>x</p>'))
    view.unmount()
    // The phone (no provider) renders without scripts.
    render(<PageFrame title="評分紀錄" html="<p>x</p>"/>)
    const phone = screen.getByTitle('評分紀錄')
    expect(phone.getAttribute('sandbox')).toBe('')
    expect(phone.getAttribute('sandbox')).not.toContain('allow-same-origin')
  })
})
