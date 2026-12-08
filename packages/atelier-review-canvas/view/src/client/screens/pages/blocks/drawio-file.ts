import { expandDrawio } from '../../../../shared/drawio-xml'

/** A page draw.io stored compressed: base64 of raw deflate. */
async function inflate(base64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
  const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream('deflate-raw'))
  return new Response(stream).text()
}

/**
 * A `.drawio` file with every compressed page expanded, as the page stores it. Throws `DrawioError` when it is
 * no draw.io file or a page cannot be read.
 */
export async function expandedDrawio(xml: string): Promise<string> {
  // The compressed pages are found first (each read as an empty model), inflated, then put in their place.
  const packed: string[] = []
  expandDrawio(xml, data => { packed.push(data); return encodeURIComponent('<mxGraphModel/>') })
  if (!packed.length) return xml
  const plain = new Map<string, string | null>()
  for (const data of packed) plain.set(data, await inflate(data).catch(() => null))
  return expandDrawio(xml, data => {
    const text = plain.get(data)
    if (text == null) throw new Error('unreadable page')
    return text
  })
}

/** Saves the file through the browser's save dialog (the view may download only with the draw.io capability). */
export function downloadDrawio(xml: string, title: string) {
  const name = `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'diagram'}.drawio`
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([xml], { type: 'application/vnd.jgraph.mxfile' }))
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 0)
}
