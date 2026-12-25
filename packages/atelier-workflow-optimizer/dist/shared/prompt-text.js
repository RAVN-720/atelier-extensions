"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.wholeSentences = exports.spanMatches = exports.sentenceTexts = exports.appendSentence = exports.sentenceAt = exports.promptSentences = void 0;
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
exports.spanQuote = spanQuote;
exports.sentenceSpan = sentenceSpan;
exports.spanRange = spanRange;
exports.spansOverlap = spansOverlap;
exports.pairSentences = pairSentences;
exports.draftSentences = draftSentences;
exports.draftChanges = draftChanges;
exports.renderTranslation = renderTranslation;
exports.diffText = diffText;
exports.instructionGroups = instructionGroups;
const prompt_wasm_json_1 = require("./prompt-wasm.json");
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
const squash = (text) => text.replace(/\s+/g, '');
/** The sentences of a text as they read. */
const sentenceTexts = (text) => (0, exports.promptSentences)(text).map(({ start, end }) => text.slice(start, end));
exports.sentenceTexts = sentenceTexts;
/** What a span selects of the given sentences, as its quote is written; null when it does not fit them. */
function spanQuote(sentences, span) {
    const { from, to } = span;
    if (![from.sentence, from.offset, to.sentence, to.offset].every(Number.isInteger))
        return null;
    if (from.sentence < 0 || to.sentence >= sentences.length || from.sentence > to.sentence || (from.sentence === to.sentence && from.offset >= to.offset))
        return null;
    const parts = [];
    for (let index = from.sentence; index <= to.sentence; index++) {
        const sentence = sentences[index];
        if (sentence === null)
            return null;
        const start = index === from.sentence ? from.offset : 0, end = index === to.sentence ? to.offset : sentence.length;
        if (start < 0 || end > sentence.length || start > end)
            return null;
        parts.push(sentence.slice(start, end));
    }
    return parts.join(' ');
}
const spanMatches = (sentences, span) => {
    const quote = spanQuote(sentences, span);
    return quote !== null && squash(quote) !== '' && squash(quote) === squash(span.quote);
};
exports.spanMatches = spanMatches;
/** The span over whole sentences of the original. */
function sentenceSpan(text, first, last = first) {
    const sentences = (0, exports.sentenceTexts)(text);
    if (first < 0 || last >= sentences.length || first > last)
        return null;
    const span = { from: { sentence: first, offset: 0 }, to: { sentence: last, offset: sentences[last].length } };
    return { ...span, locale: null, quote: spanQuote(sentences, span) };
}
/** Whether a span covers each of its sentences whole. */
const wholeSentences = (sentences, span) => span.from.offset === 0 && span.to.offset === (sentences[span.to.sentence]?.length ?? -1);
exports.wholeSentences = wholeSentences;
/** Where an original-language span lies in the text. */
function spanRange(text, span) {
    const sentences = (0, exports.promptSentences)(text), first = sentences[span.from.sentence], last = sentences[span.to.sentence];
    return first && last ? { start: first.start + span.from.offset, end: last.start + span.to.offset } : null;
}
const before = (a, b) => a.sentence < b.sentence || (a.sentence === b.sentence && a.offset < b.offset);
/** Two decisions meet when their words do; across languages, when they share a sentence. */
function spansOverlap(a, b) {
    if (!a || !b)
        return !a && !b;
    if (a.locale !== b.locale)
        return a.from.sentence <= b.to.sentence && b.from.sentence <= a.to.sentence;
    return before(a.from, b.to) && before(b.from, a.to);
}
const compiled = new WebAssembly.Module(Buffer.from(prompt_wasm_json_1.wasm, 'base64'));
const instantiate = (equal) => new WebAssembly.Instance(compiled, { env: { equal } }).exports;
let cached;
// IDs preserve exact JS equality. Only edit construction needs UTF-16 code
// units and sentence offsets. Custom comparisons may call the planner again,
// so give them a private instance that cannot retain their closure.
function compare(left, right, alias, diff) {
    const custom = typeof alias === 'function';
    const kernel = custom ? instantiate((i, j) => alias(i, right[j])) : (cached ??= instantiate(() => false));
    const buffer = (n) => {
        if (n > 0x1fffffff)
            throw new RangeError('Comparison exceeds Wasm address space');
        const ptr = kernel.reserve(n);
        return new Uint32Array(kernel.memory.buffer, ptr, n);
    };
    try {
        const extra = diff ? 2 * (left.length + right.length) + diff.base.length + diff.next.length : 0;
        const words = buffer(3 + 2 * left.length + right.length + extra);
        words.set([left.length, right.length, diff?.base.length ?? 0]);
        let pos = 3;
        if (!custom) {
            const ids = new Map();
            const intern = (value) => {
                if (value == null)
                    return 0;
                if (!ids.has(value))
                    ids.set(value, ids.size + 1);
                return ids.get(value);
            };
            for (let i = 0; i < left.length; i++) {
                words[pos++] = intern(left[i]);
                words[pos++] = intern(alias[i]);
            }
            for (const value of right)
                words[pos++] = intern(value);
        }
        if (diff) {
            for (const rows of [diff.a, diff.b])
                for (const row of rows) {
                    words[pos++] = row.start;
                    words[pos++] = row.end;
                }
            for (const text of [diff.base, diff.next]) {
                for (let i = 0; i < text.length; i++)
                    words[pos++] = text.charCodeAt(i);
            }
        }
        const n = kernel.evaluate(diff ? 2 : custom ? 1 : 0);
        if (!n)
            throw new Error('Invalid comparison input');
        return buffer(n).subarray(1);
    }
    catch (error) {
        if (!custom)
            cached = undefined;
        throw error;
    }
    finally {
        if (!custom && kernel.memory.buffer.byteLength > 4 * 1024 * 1024)
            cached = undefined;
    }
}
/** Which sentence became which: equal ones by order, the rest in the gaps between them, one to one. */
function pairSentences(base, next, alias = []) {
    const out = compare(base, next, alias);
    const toNew = [];
    for (let i = 0; i < base.length; i++) {
        const code = out[i];
        toNew.push(code ? { index: (code & 0x7fffffff) - 1, same: !!(code >>> 31) } : null);
    }
    return { toNew, added: Array.from(out.subarray(base.length)) };
}
/**
 * The sentences of an edited text, cut where the prompt cuts them: a translation that itself reads as
 * several sentences stays one while the person left it as it was.
 */
function draftSentences(text, shown) {
    const known = new Set(shown.flatMap(row => row ?? [])), ranges = (0, exports.promptSentences)(text), out = [];
    for (let at = 0; at < ranges.length; at++) {
        let last = at;
        for (let end = at + 1; end < Math.min(ranges.length, at + 8); end++)
            if (known.has(text.slice(ranges[at].start, ranges[end].end)))
                last = end;
        out.push({ ...ranges[at], end: ranges[last].end });
        at = last;
    }
    return out;
}
/** What a draft did to each sentence of its base. */
function draftChanges(pairing) {
    return {
        changed: pairing.toNew.flatMap((to, sentence) => to?.same ? [] : [{ sentence, kind: to ? 'changed' : 'removed' }]),
        added: pairing.added.length
    };
}
/** The whole text in a translation: every sentence in place, untranslated ones in the original. */
function renderTranslation(text, sentences) {
    let out = '', at = 0;
    (0, exports.promptSentences)(text).forEach((range, index) => {
        out += text.slice(at, range.start) + (sentences[index] ?? text.slice(range.start, range.end));
        at = range.end;
    });
    return out + text.slice(at);
}
/**
 * The smallest ordered edits that turn one text into the other, cut at sentences:
 * everything between two kept sentences that differs is one edit.
 */
function diffText(base, next) {
    const a = (0, exports.promptSentences)(base), b = (0, exports.promptSentences)(next);
    const out = compare(a.map(s => base.slice(s.start, s.end)), b.map(s => next.slice(s.start, s.end)), [], { base, next, a, b });
    const edits = [];
    for (let i = 0; i < out.length; i += 4) {
        edits.push({ start: out[i], end: out[i + 1], text: next.slice(out[i + 2], out[i + 3]) });
    }
    return edits;
}
/** Keep decision text on the host. Rust returns the ordered membership of
 * each group as indices into the original list, never a copy of the prose. */
function instructionGroups(rows) {
    const groups = [];
    if (!rows.length)
        return groups;
    const n = rows.reduce((total, row) => total + 1 + row.sentences.length, 0);
    if (n > 0x1fffffff)
        throw new RangeError('Instruction list exceeds Wasm address space');
    const engine = instantiate(() => false);
    const start = engine.reserve(n);
    const input = new Uint32Array(engine.memory.buffer, start, n);
    let offset = 0;
    for (const row of rows) {
        input[offset++] = row.sentences.length;
        input.set(row.sentences, offset);
        offset += row.sentences.length;
    }
    const size = engine.evaluate(3);
    if (!size)
        throw new Error('Invalid instruction groups');
    const result = engine.reserve(size);
    const output = new Uint32Array(engine.memory.buffer, result, size);
    let i = 0;
    while (i < output.length) {
        const count = output[i++], asked = [], sentences = new Set();
        for (let j = 0; j < count; j++) {
            const row = rows[output[i++]];
            asked.push(row.decision);
            for (const sentence of row.sentences)
                sentences.add(sentence);
        }
        groups.push({ asked, sentences });
    }
    return groups;
}
