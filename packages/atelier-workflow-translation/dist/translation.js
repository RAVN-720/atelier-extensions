// Compatibility exports for standalone consumers of the translation contract.
const guest = require('./scheduler.js')
exports.TRANSLATION_BATCH = guest.TRANSLATION_BATCH
exports.TRANSLATION_LIMITS = guest.TRANSLATION_LIMITS
exports.translationPrompt = guest.translationPrompt
exports.translationAnswers = guest.translationAnswers
exports.createTranslationService = guest.createTranslationService
