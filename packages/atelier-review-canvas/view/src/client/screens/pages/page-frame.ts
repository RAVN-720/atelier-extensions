/** The policy every HTML page runs under (docs/task-pages.md): inline only, no network. */
export const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:"
const PREFIX = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`
/** The agent's own doctype, after only what the HTML parser itself skips (a BOM, HTML whitespace). */
const DOCTYPE = /^﻿?[\t\n\f\r ]*<!doctype[^>]*>/i

/**
 * The agent's document behind our own doctype and the policy. Nothing of the
 * agent's comes first: right after a doctype the parser opens `<head>` for the
 * meta, whatever follows (a comment, a fake `<head>`, a character the parser
 * reads as text). The agent's own leading doctype is dropped so it does not
 * stand alone after ours; any other one is ignored by the parser.
 */
export function pageSrcdoc(html: string): string {
  return PREFIX + html.replace(DOCTYPE, '')
}

/** `allow-scripts` only where the host allows it; never `allow-same-origin`, so a page cannot reach the app. */
export const pageSandbox = (allowScripts: boolean) => allowScripts ? 'allow-scripts' : ''
