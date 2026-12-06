'use strict'

module.exports = function previewStatusKey(context) {
  const match = /^Vercel(?:\s+[–-]\s+(.+))?$/.exec(context)
  return match ? match[1] ?? '' : undefined
}
