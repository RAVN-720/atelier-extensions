// Keep explicit named exports for Node ESM consumers of this CommonJS API.
const { editor } = require('./prompt-reader.js')
exports.frontMatter = editor.frontMatter
exports.promptLines = editor.promptLines
exports.hiddenLines = editor.hiddenLines
exports.hiddenRegions = editor.hiddenRegions
exports.promptSentences = editor.promptSentences
exports.sentenceAt = editor.sentenceAt
exports.removalRange = editor.removalRange
exports.orderEdits = editor.orderEdits
exports.applyEdits = editor.applyEdits
exports.appendSentence = editor.appendSentence
exports.appendSentences = editor.appendSentences
exports.rebaseRange = editor.rebaseRange
exports.withoutFinalPunctuation = editor.withoutFinalPunctuation
exports.skillSummary = editor.skillSummary
exports.promptLocale = editor.promptLocale
