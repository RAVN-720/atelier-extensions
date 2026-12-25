"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.appendSentence = exports.sentenceAt = exports.promptSentences = void 0;
exports.frontMatter = frontMatter;
exports.promptLines = promptLines;
exports.hiddenLines = hiddenLines;
exports.hiddenRegions = hiddenRegions;
exports.removalRange = removalRange;
exports.orderEdits = orderEdits;
exports.applyEdits = applyEdits;
exports.appendSentences = appendSentences;
exports.rebaseRange = rebaseRange;
exports.withoutFinalPunctuation = withoutFinalPunctuation;
exports.skillSummary = skillSummary;
exports.promptLocale = promptLocale;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;
const read = require('../../dist/shared/prompt-reader.js');
function frontMatter(text) { return read(text, 4); }
function promptLines(text) { return read(text, 1); }
function hiddenLines(text) {
    return read(text, 2);
}
function hiddenRegions(text) { return read(text, 3); }
const promptSentences = (text) => read(text, 0);
exports.promptSentences = promptSentences;
/** The sentence a range belongs to: the one it equals, or the only one that holds it. */
const sentenceAt = (sentences, range) => sentences.find(sentence => sentence.start <= range.start && range.end <= sentence.end) ?? null;
exports.sentenceAt = sentenceAt;
/**
 * What goes away with a sentence: a bullet, row or quote takes its whole line,
 * a sentence of a paragraph takes the space that separated it.
 */
function removalRange(text, sentence) {
    if (sentence.form !== 'prose') {
        const newline = text.indexOf('\n', sentence.end);
        if (newline >= 0)
            return { start: sentence.lineStart, end: newline + 1 };
        return { start: sentence.lineStart > 0 ? sentence.lineStart - 1 : 0, end: text.length };
    }
    let end = sentence.end;
    while (end < text.length && /[^\S\n]/.test(text[end]))
        end++;
    if (end < text.length && text[end] === '\n' && /\S/.test(text[end + 1] ?? '') && !BULLET.test(lineAt(text, end + 1))) {
        // A wrapped paragraph: the next line continues it.
        if (text[sentence.start - 1] === '\n' || sentence.start === 0)
            return { start: sentence.start, end: end + 1 };
    }
    if (end > sentence.end && text[end] !== '\n' && end < text.length)
        return { start: sentence.start, end };
    if (end === sentence.end && end < text.length && text[end] !== '\n')
        return { start: sentence.start, end };
    // The last sentence of its line takes the space before it.
    let start = sentence.start;
    while (start > 0 && /[^\S\n]/.test(text[start - 1]))
        start--;
    if (start === 0 || text[start - 1] === '\n') {
        // Alone on its line: the line break goes with it.
        if (text[end] === '\n')
            return { start, end: end + 1 };
        return { start: start > 0 ? start - 1 : 0, end };
    }
    return { start, end };
}
const lineAt = (text, at) => { const end = text.indexOf('\n', at); return text.slice(at, end < 0 ? text.length : end); };
/** Ordered edits whose removals no longer overlap; a run of removals to the end of a line takes the space before it. */
function orderEdits(text, edits) {
    const out = [];
    let at = 0, head = 0;
    for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
        const overlaps = edit.text === '' && edit.start < at;
        if (!out.length || edit.text !== '' || edit.start > at)
            head = out.length;
        out.push(overlaps ? { ...edit, start: Math.min(edit.end, at) } : edit);
        if (overlaps && head < out.length - 1) {
            let start = out[head].start;
            const floor = head ? out[head - 1].end : 0;
            while (start > floor && /[^\S\n]/.test(text[start - 1]))
                start--;
            out[head] = { ...out[head], start };
        }
        at = Math.max(at, edit.end);
    }
    return out;
}
function applyEdits(text, edits) {
    let out = '', at = 0;
    for (const edit of edits) {
        if (edit.start < at || edit.end < edit.start || edit.end > text.length)
            throw new Error('Edits must be ordered, inside the text and not overlap');
        out += text.slice(at, edit.start) + edit.text;
        at = edit.end;
    }
    return out + text.slice(at);
}
/** A rule at the end of a prompt: the form its last line uses, or a bullet. */
const appendSentence = (text, sentence) => appendSentences(text, [sentence]);
exports.appendSentence = appendSentence;
function appendSentences(text, sentences) {
    const base = text.trimEnd(), added = sentences.map(sentence => `- ${sentence.trimEnd()}`).join('\n');
    return !sentences.length ? text : base ? `${base}\n${added}` : added;
}
/**
 * The same sentence in another version of the text: by its exact words and which
 * occurrence of them it was. Null when it is gone.
 */
function rebaseRange(before, after, range) {
    if (before === after)
        return range;
    const words = before.slice(range.start, range.end);
    const occurrence = (0, exports.promptSentences)(before).filter(sentence => sentence.start < range.start && before.slice(sentence.start, sentence.end) === words).length;
    const same = (0, exports.promptSentences)(after).filter(sentence => after.slice(sentence.start, sentence.end) === words);
    const match = same[occurrence] ?? null;
    return match ? { start: match.start, end: match.end } : null;
}
/** The sentence without its closing punctuation: the words underlined when a check names none. */
function withoutFinalPunctuation(text, sentence) {
    let end = sentence.end;
    while (end > sentence.start + 1 && /[。．.!?！？；;：:…]/.test(text[end - 1]))
        end--;
    return { start: sentence.start, end };
}
/** One line that says what a skill is for: its front matter description, else its first sentence. */
function skillSummary(text) {
    const described = frontMatter(text)?.body.match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
    const [first] = (0, exports.promptSentences)(text);
    const line = (described || (first ? text.slice(first.start, first.end) : '')).replace(/\s+/g, ' ');
    return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}
/** The language a prompt is written in, as far as its letters tell. */
function promptLocale(text) { return read(text, 5); }
