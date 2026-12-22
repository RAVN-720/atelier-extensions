'use strict'

/** The words of a comment without quotes, code and HTML comments: what the author says, not what they repeat. */
function spoken(markdown) {
  const kept = []
  let fence = null, comment = false, blank = true, list = false, code = false
  const skip = () => (kept.push(''), (blank = true))
  for (let line of String(markdown ?? '').split(/\r?\n/)) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null
      continue
    }
    // An HTML comment that starts a line runs to its end, blank lines and fences included.
    const opened = comment
    while (comment || /^ {0,3}<!--/.test(line)) {
      const end = line.indexOf('-->')
      comment = end < 0
      line = comment ? '' : line.slice(end + 3)
      if (comment) break
    }
    if (comment || (opened && !line.trim())) {
      skip()
      continue
    }
    const open = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(`{3,}(?=[^`]*$)|~{3,})/.exec(line)
    if (open) {
      fence = open[1]
      continue
    }
    if (!line.trim() || /^\s*(?:[-*+]\s+|\d+[.)]\s+)?>/.test(line)) {
      skip()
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
    // Whichever starts first wins: a comment opener inside code is code, and a backtick inside a comment is comment.
    .map((paragraph) => paragraph.replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|<!--[\s\S]*?-->/g, ' '))
    .join('\n\n')
    .replace(/<(pre|code|blockquote)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
}

/**
 * Whether the text addresses `login` itself: not a longer name, a team of that name, an address, a domain or a link.
 * Emphasis (`_@mei_`) and a list of people (`@kai/@mei`) still address each.
 */
function mentions(markdown, login) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(login || '')) return false
  const before = '(?:(?<![\\w@./`-])|(?<=(?<![\\w@./`-])_{1,3})|(?<=(?<![\\w@./`-])(?:@[\\w-]+/){1,50}))'
  return new RegExp(before + '@' + login + '(?!_*[A-Za-z0-9-]|/[\\w-]|\\.+\\w)', 'i').test(spoken(markdown))
}

module.exports = { mentions, spoken }
