"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.countsAsRule = exports.EMPHASIS = exports.SENTENCE_KINDS = exports.WORKFLOW_PROMPT_BUDGETS = exports.WORKFLOW_PROMPT_SCORER_VERSION = void 0;
exports.shapeOf = shapeOf;
exports.skillRules = skillRules;
exports.noteSkillRules = noteSkillRules;
const prompt_text_1 = require("../dist/shared/prompt-text");
/**
 * Which sentences of a skill are rules: the one classification the page score, the
 * daily corpus and the judges use, so an explanation or an example is judged nowhere.
 */
exports.WORKFLOW_PROMPT_SCORER_VERSION = 'workflow-prompt-v1';
/** Characters of the corpus blocks a workflow page writes (prompt-scorer.ts BLOCK_BUDGETS). */
exports.WORKFLOW_PROMPT_BUDGETS = { workflow_prompt: 1500, skill: 6000 };
exports.SENTENCE_KINDS = {
    rule: 'it tells the agent to do, check, choose or avoid something', explanation: 'it explains, introduces or gives a reason; nothing to follow', example: 'an example or sample of something',
    quote: "someone else's words or a sample of text to produce", pointer: 'it only says where to read more'
};
const POINTER = /^(?:load|see|read|reference|details?|讀取|參考|詳見|見)\s*[:：]|^(?:見|詳見|參考|see)\s+\[?[`\w./-]+\.md/i;
/** The corpus scorer's emphasis words (prompt-scorer.ts EMPHASIS), for the words at fault. */
exports.EMPHASIS = /\b(?:MUST|NEVER|ALWAYS|IMPORTANT|CRITICAL|REQUIRED|ONLY|BEFORE|AFTER|NOT|ALL|EVERY)\b|\*\*(?:never|always|must|do not|don't|only)\*\*|必須|禁止|絕對|不可|不得|務必/;
/** What a sentence is, as far as its shape tells; null needs the judge. */
function shapeOf(text, form) {
    if (form === 'quote')
        return 'quote';
    if (POINTER.test(text) && text.length < 160)
        return 'pointer';
    if (/^(?:e\.g\.|for example|example|例如|範例)[\s:：,，]/i.test(text))
        return 'example';
    const cjk = (text.match(/[㐀-鿿]/g) ?? []).length;
    if (cjk < 4 && text.length < 12)
        return 'explanation';
    // A lead-in to a list says nothing on its own; shouted, it is a rule someone meant.
    if (/[:：]$/.test(text) && text.length <= 60 && !exports.EMPHASIS.test(text))
        return 'explanation';
    return null;
}
/** A judged kind that counts as a rule; what the judge could not say counts too. */
const countsAsRule = (verdict) => verdict === undefined || verdict === 'rule' || verdict === 'unjudgeable';
exports.countsAsRule = countsAsRule;
/**
 * A skill's rule sentences, one a line, the way the page reads them. One the judge has not classified
 * stays out: binding a skill asks the corpus nothing before this service asked about it.
 */
function skillRules(db, text, hash) {
    const verdict = db.prepare("SELECT verdict FROM prompt_judgements WHERE question_kind = 'wp_kind' AND key_hash = ? AND scorer_version = ?");
    return (0, prompt_text_1.promptSentences)(text).flatMap(range => {
        const sentence = text.slice(range.start, range.end);
        const judged = shapeOf(sentence, range.form) === null ? verdict.get(hash(sentence), exports.WORKFLOW_PROMPT_SCORER_VERSION) : undefined;
        if (!judged || !(0, exports.countsAsRule)(judged.verdict))
            return [];
        // A table row reads as it does in every other block.
        const words = range.form === 'row' ? sentence.split('|').map(cell => cell.trim()).filter(Boolean).join(' — ') : sentence;
        return [`- ${words.replace(/\s*\n\s*/g, ' ')}`];
    }).join('\n');
}
/** A rule that moves into a skill is one there too: it keeps its place in the daily score without being asked about again. */
function noteSkillRules(db, sentences, hash, now = Date.now()) {
    const put = db.prepare("INSERT OR IGNORE INTO prompt_judgements (question_kind, key_hash, verdict, scorer_version, judged_at) VALUES ('wp_kind', ?, 'rule', ?, ?)");
    for (const sentence of sentences)
        put.run(hash(sentence), exports.WORKFLOW_PROMPT_SCORER_VERSION, now);
}
