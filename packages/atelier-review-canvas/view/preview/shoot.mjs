// Visual proof for blocks pages: builds view/preview/blocks-preview.tsx and photographs every fixture page
// in dark and light at 900 and 1400 px page widths through headless Chrome (DevTools protocol), plus the
// slides at full screen, the diagram editor mid-edit and the narrow layouts.
// `board` photographs a canvas page placed by frames instead (view/preview/board-preview.tsx): the whole plane,
// a row read closely, a board being moved and one being resized, in dark and light.
// ATELIER_CHECKOUT=/path/to/atelier node view/preview/shoot.mjs <out dir> [blocks|board]   (run from the package folder)
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { viewBundle } from '../bundle-options.mjs'

const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to the core checkout whose tokens to use')
const out = resolve(process.argv[2] ?? 'preview-shots')
const mode = process.argv[3] ?? 'blocks'
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const work = mkdtempSync(join(tmpdir(), 'blocks-preview-'))
mkdirSync(out, { recursive: true })

await build({ ...viewBundle, entryPoints: [resolve(`view/preview/${mode}-preview.tsx`)], outfile: join(work, 'preview.js'), target: 'chrome120' })
const styles = join(checkout, 'src/renderer/styles')
const css = (variant) => ['domains/foundation.css', 'domains/theme-dark.css', ...(variant === 'wuwa' ? ['themes/glass.css', 'themes/wuwa.css'] : [])]
for (const variant of ['', 'wuwa']) writeFileSync(join(work, `index${variant ? `-${variant}` : ''}.html`), `<!doctype html><html lang="zh-Hant"${variant ? ` data-ui-style="glass" data-ui-variant="${variant}"` : ''}><head><meta charset="utf-8">
${css(variant).map(file => `<link rel="stylesheet" data-host-css href="${pathToFileURL(join(styles, file))}">`).join('\n')}
<link rel="stylesheet" href="preview.css">
<style>html,body{margin:0;background:var(--canvas);font-family:var(--font-reading, var(--font));} .preview-frame{box-sizing:content-box;padding:24px;} .preview-frame > .task-page.task-page{height:100%;}</style>
</head><body><div id="host-probe"></div><div id="root"></div><script>
const theme = new URLSearchParams(location.search).get('theme'); document.getElementById('host-probe').setAttribute('data-theme', theme === 'light' ? 'light' : 'dark')
</script><script src="preview.js"></script></body></html>`)

// ---- Chrome over the DevTools protocol ------------------------------------------------
const port = 9300 + Math.floor(Math.random() * 500)
const browser = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${join(work, 'profile')}`, '--allow-file-access-from-files', '--hide-scrollbars', '--force-color-profile=srgb', '--window-size=1500,1000', 'about:blank'], { stdio: 'ignore' })
const sleep = ms => new Promise(done => setTimeout(done, ms))
let target
for (let attempt = 0; attempt < 50 && !target; attempt++) {
  await sleep(200)
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(entry => entry.type === 'page') } catch { /* not up yet */ }
}
if (!target) throw new Error('Chrome did not start')
const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
let next = 0
const pending = new Map()
socket.onmessage = message => { const data = JSON.parse(message.data); if (data.id && pending.has(data.id)) { pending.get(data.id)(data); pending.delete(data.id) } }
const send = (method, params = {}) => new Promise((done, fail) => { const id = ++next; pending.set(id, data => data.error ? fail(new Error(`${method}: ${data.error.message}`)) : done(data.result)); socket.send(JSON.stringify({ id, method, params })) })
const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value
await send('Page.enable')
await send('Runtime.enable')

async function open({ page, theme, width, variant = '', height = 900 }) {
  await send('Emulation.setDeviceMetricsOverride', { width: width + 48, height, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: `${pathToFileURL(join(work, `index${variant ? `-${variant}` : ''}.html`))}?page=${page}&width=${width}&theme=${theme}` })
  for (let attempt = 0; attempt < 100; attempt++) { await sleep(100); if (await evaluate('window.__ready === true')) break }
  await settle()
}
async function settle() {
  for (let attempt = 0; attempt < 50; attempt++) { await sleep(100); if (await evaluate("!document.querySelector('.bk-page .loading-skeleton')")) break }
  await evaluate('document.fonts.ready.then(() => true)')
  await sleep(250)
}
async function shoot(name, { full = true } = {}) {
  const metrics = await send('Page.getLayoutMetrics')
  const width = Math.ceil(metrics.cssContentSize.width), height = full ? Math.ceil(metrics.cssContentSize.height) : Math.ceil(metrics.cssLayoutViewport.clientHeight)
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, clip: { x: 0, y: full ? 0 : metrics.cssVisualViewport.pageY, width, height, scale: 1 } })
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'))
  console.log(`${name}.png  ${width}×${height}`)
}
const center = async selector => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'mouse' })
async function click(selector) { const { x, y } = await center(selector); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(120) }
async function clickAt(x, y) { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(120) }
async function drag(selector, dx, dy) {
  const { x, y } = await center(selector)
  await mouse('mousePressed', x, y)
  for (let step = 1; step <= 8; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx * step / 8, y: y + dy * step / 8, button: 'left', buttons: 1 })
  await mouse('mouseReleased', x + dx, y + dy)
  await sleep(150)
}
async function type(text) { await send('Input.insertText', { text }); await sleep(80) }
async function key(name, code = name) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode: name === 'Enter' ? 13 : 0 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code }) ; await sleep(80) }

async function shootBoard() {
  const press = async (x, y, type) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
  const dragBy = async (x, y, dx, dy, release) => {
    await press(x, y, 'mousePressed')
    for (let step = 1; step <= 10; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + dx * step / 10, y: y + dy * step / 10, button: 'left', buttons: 1 })
    if (release) await press(x + dx, y + dy, 'mouseReleased')
    await sleep(250)
  }
  const openBoard = async theme => {
    await open({ page: 'board', theme, width: 1400, height: 948 })
    for (let attempt = 0; attempt < 50; attempt++) { await sleep(100); if (await evaluate("!document.querySelector('.cv-board-image[data-loading]')")) break }
    await sleep(200)
  }
  const keyOn = async name => { await evaluate("document.querySelector('.cv-board').focus()"); await key(name, name === '0' ? 'Digit0' : name) }
  for (const theme of ['dark', 'light']) {
    // The whole plane, then the opening look (the plane's width), then a row read closely.
    await openBoard(theme)
    await keyOn('0'); await sleep(900)
    await shoot(`board-all-${theme}`)
    await openBoard(theme)
    await shoot(`board-open-${theme}`)
    for (let step = 0; step < 4; step++) { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 40, y: 60, deltaX: 0, deltaY: -40, modifiers: 2 }); await sleep(60) }
    await sleep(400)
    await shoot(`board-row-${theme}`)
    // Moving a board by its name (mid-drag), then resizing one by its right edge (hovered, then saved).
    await openBoard(theme)
    const name = await center('.cv-board-label[data-page="screen-1-2"] [data-move]')
    await dragBy(name.x, name.y, 60, 140, false)
    await shoot(`board-moving-${theme}`)
    await press(name.x + 60, name.y + 140, 'mouseReleased'); await sleep(400)
    const edge = await evaluate(`(() => { const r = document.querySelector('[data-resize="screen-1-1"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edge.x - 20, y: edge.y })
    await sleep(250)
    await shoot(`board-hover-${theme}`)
    await dragBy(edge.x, edge.y, 80, 0, true)
    await sleep(400)
    await shoot(`board-resized-${theme}`)
    const saves = await evaluate("JSON.stringify(window.__daemon.calls.filter(call => call.path === 'taskPage.arrange').map(call => call.input.frames))")
    console.log(`${theme}: arrange ${saves}`)
  }
}

try {
  if (mode === 'board') await shootBoard()
  else for (const page of ['longform', 'dashboard', 'slides', 'columns', 'diagram']) for (const theme of ['dark', 'light']) for (const width of [900, 1400]) {
    await open({ page, theme, width })
    await shoot(`${page}-${theme}-${width}`)
  }
  if (mode === 'blocks') await shootBlocks()
} finally {
  socket.close()
  browser.kill()
  await sleep(300)
  rmSync(work, { recursive: true, force: true })
}

async function shootBlocks() {
  // Long form scrolled: the contents stay at the top of the page and mark the section being read.
  for (const theme of ['dark', 'light']) {
    await open({ page: 'longform', theme, width: 1400, height: 800 })
    await evaluate('window.scrollTo(0, document.documentElement.scrollHeight * 0.55)')
    await sleep(400)
    await shoot(`longform-scrolled-${theme}-1400`, { full: false })
  }
  // Narrow pages: stacked dashboard and columns, view-only diagram.
  for (const page of ['dashboard', 'columns', 'diagram']) { await open({ page, theme: 'dark', width: 600 }); await shoot(`${page}-dark-600`) }
  // Slides at full screen.
  for (const theme of ['dark', 'light']) {
    await open({ page: 'slides', theme, width: 1400, height: 860 })
    await click('.bk-slide-thumbs button:nth-of-type(4)')
    await click('.task-page-full-button')
    await settle()
    await shoot(`slides-fullscreen-${theme}-1400`, { full: false })
  }
  // The diagram in Excalidraw: loading saves nothing; R then a drag draws a box, A then a drag draws an arrow, and the drawing is saved once it rests.
  const diagramSaves = "window.__daemon.calls.filter(call => call.path === 'taskPage.edit' && call.input.op.kind === 'diagram').length"
  for (const theme of ['dark', 'light']) for (const width of [1400, 900]) {
    await open({ page: 'diagram', theme, width })
    await sleep(1500)
    if (await evaluate(diagramSaves) !== 0) throw new Error('loading the diagram saved it')
    const stage = await evaluate(`(() => { const r = document.querySelector('.bk-dg-stage').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
    const [x, y] = [stage.x + stage.w * 0.72, stage.y + stage.h * 0.72]
    await clickAt(x, y)
    await key('r', 'KeyR')
    await mouse('mousePressed', x, y)
    for (let step = 1; step <= 8; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 18 * step, y: y + 8 * step, button: 'left', buttons: 1 })
    await mouse('mouseReleased', x + 144, y + 64)
    await key('a', 'KeyA')
    await mouse('mousePressed', x + 72, y - 10)
    for (let step = 1; step <= 8; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 72 - 10 * step, y: y - 10 - 12 * step, button: 'left', buttons: 1 })
    await mouse('mouseReleased', x - 8, y - 106)
    await sleep(1500)
    if (await evaluate(diagramSaves) !== 1) throw new Error(`drawing saved ${await evaluate(diagramSaves)} times, not once`)
    await shoot(`diagram-editing-${theme}-${width}`)
  }
  // Before and after side by side.
  await open({ page: 'slides', theme: 'dark', width: 1400 })
  await click('.bk-slide-thumbs button:nth-of-type(4)')
  await click('[aria-label="對照方式"] button:nth-of-type(2)')
  await settle()
  await shoot('compare-side-dark-1400')
  // A month's edition: the same page under the 鳴潮 tokens.
  for (const theme of ['dark', 'light']) { await open({ page: 'longform', theme, width: 900, variant: 'wuwa' }); await shoot(`longform-wuwa-${theme}-900`) }
}
