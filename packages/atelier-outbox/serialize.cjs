'use strict'

// Offsets use UTF-16, just like DOM selections and String.slice. Never infer an
// identity from the label: two people can have the same display name.
function check(ok) {
  if (!ok) throw new Error('標註對象或文字已變更，請重新選擇。')
}

// Don't offer chips in code or hidden comments, or when adjacent characters
// would turn the username into an email address, escape or team reference.
function githubBoundary(text, start, end) {
  if (/[\w@/\\`]/.test(text[start - 1] || '') || /[\w/\-`]/.test(text[end] || '')) return false
  const before = text.slice(0, start) + '@'
  if (before.lastIndexOf('<!--') > before.lastIndexOf('-->')) return false
  let fence = '', inline = '', line
  for (line of before.split('\n')) {
    const block = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line)
    if (fence) {
      if (block?.[1].startsWith(fence) && !block[2].trim()) fence = ''
    } else if (block) {
      fence = block[1]
      inline = ''
    } else if (!line.trim()) {
      inline = ''
    } else {
      for (const [token] of line.matchAll(/\\.|`+/g)) {
        if (token[0] === '`') inline = token === inline ? '' : inline || token
      }
    }
  }
  return !fence && !inline && !/^(?: {4}| {0,3}\t)/.test(line) && !/\]\([^)]*$/.test(line)
}

function validateMentions(platform, text, mentions = []) {
  check(typeof text === 'string' && Array.isArray(mentions))
  let previous = 0
  return mentions.map(mention => {
    const { start, end, id, label, scope } = mention || {}
    check(Number.isInteger(start) && Number.isInteger(end) && start >= previous && end > start && end <= text.length)
    check(typeof id === 'string' && text.slice(start, end) === label && label.trim() && !/[\u0000-\u001f\u007f]/.test(label))
    if (platform === 'github') {
      check(/^[a-z0-9][a-z0-9_-]{0,38}$/i.test(id) && label === '@' + id)
      check(githubBoundary(text, start, end))
    } else if (platform === 'asana') {
      check(/^[1-9]\d{0,31}$/.test(id))
    } else {
      check(platform === 'slack' && /^[UWCG][A-Z0-9]{1,63}$/.test(id))
      check(label[0] === (/^[CG]/.test(id) ? '#' : '@') && label.length > 1)
    }
    previous = end
    return { start, end, id, label, ...(scope === undefined ? {} : { scope }) }
  })
}

function slackBody(text, mentions) {
  let body = '', at = 0
  for (const { start, end, id, label } of validateMentions('slack', text, mentions)) {
    body += text.slice(at, start) + '<' + label[0] + id + '>'
    at = end
  }
  return body + text.slice(at)
}

function slackDisplay(raw, names, workspace) {
  const mentions = []
  let text = '', at = 0
  for (const match of raw.matchAll(/<(@[UW]|#[CG])([A-Z0-9]{1,63})>/g)) {
    const id = match[1][1] + match[2]
    const name = names?.[workspace + '/' + id]
    const label = match[1][0] + (typeof name === 'string' && name.trim() && !/[\u0000-\u001f\u007f]/.test(name) ? name : id)
    text += raw.slice(at, match.index)
    mentions.push({ start: text.length, end: text.length + label.length, id, label })
    text += label
    at = match.index + match[0].length
  }
  return { text: text + raw.slice(at), mentions }
}

module.exports = { validateMentions, slackBody, slackDisplay, githubBoundary }
