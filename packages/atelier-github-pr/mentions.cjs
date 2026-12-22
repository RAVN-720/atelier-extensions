'use strict'

/** The words of a comment without quotes, code and HTML comments: what the author says, not what they repeat. */
function spoken(markdown) {
  const kept = []
  let fence = null, blank = true, list = false, code = false
  for (const line of String(markdown ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, ' ').split(/\r?\n/)) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null
      continue
    }
    const open = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(`{3,}(?=[^`]*$)|~{3,})/.exec(line)
    if (open) {
      fence = open[1]
      continue
    }
    if (/^\s*(?:[-*+]\s+|\d+[.)]\s+)?>/.test(line)) {
      kept.push('')
      blank = true
      continue
    }
    if (!line.trim()) {
      kept.push('')
      blank = true
      continue
    }
    const indented = /^(?: {4}|\t)/.test(line)
    // An indented block is code unless it continues a paragraph or belongs to a list item.
    code = indented && !list && (blank || code)
    if (!indented) list = /^ {0,3}(?:[-*+]|\d+[.)])\s/.test(line)
    blank = false
    if (!code) kept.push(line)
  }
  return kept
    .join('\n')
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, ' '))
    .join('\n\n')
    .replace(/<(pre|code|blockquote)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
}

/** Whether the text addresses `login` itself: not a longer name, a team of that name, an address or a link. */
function mentions(markdown, login) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(login || '')) return false
  return new RegExp('(?<![\\w@./`-])@' + login + '(?![\\w-]|/[\\w-])', 'i').test(spoken(markdown))
}

module.exports = { mentions, spoken }
