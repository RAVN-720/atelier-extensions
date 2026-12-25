import type { PromptDraft, PromptSpan } from './contracts/workflow-prompts';
/**
 * Sentences of a prompt as UTF-16 ranges in the original text, and the edits
 * made by sentence. Pure and shared: the daemon scores and edits with it, the
 * preview mocks it. A sentence is one bullet, one table row or one sentence of
 * a paragraph; headings, code fences, comments and front matter hold none.
 */
export interface TextRange {
    start: number;
    end: number;
}
export type SentenceForm = 'bullet' | 'prose' | 'row' | 'quote';
export interface PromptSentence extends TextRange {
    form: SentenceForm; /** The line's bullet marker, with its indentation, sits before `start`. */
    lineStart: number;
}
/** Ordered, non-overlapping replacements against one base text. */
export interface TextEdit extends TextRange {
    text: string;
}
/** The front matter block at the top, when there is one. */
export declare function frontMatter(text: string): {
    end: number;
    body: string;
} | null;
/** A line that is written in a language and holds no sentence: the words of a heading, or the head of a table. */
export interface PromptLine extends TextRange {
    kind: 'heading' | 'header';
    lineStart: number;
    lineEnd: number;
}
export declare function promptLines(text: string): PromptLine[];
/** The lines of a text that are not read as instructions: front matter, code fences and comments. */
export declare function hiddenLines(text: string): string[];
export interface HiddenRegion extends TextRange {
    kind: 'frontmatter' | 'code' | 'comment';
}
/** Structural homes of hidden text, including empty fences and their delimiters. */
export declare function hiddenRegions(text: string): HiddenRegion[];
export declare const promptSentences: (text: string) => PromptSentence[];
/** The sentence a range belongs to: the one it equals, or the only one that holds it. */
export declare const sentenceAt: (sentences: readonly PromptSentence[], range: TextRange) => PromptSentence | null;
/**
 * What goes away with a sentence: a bullet, row or quote takes its whole line,
 * a sentence of a paragraph takes the space that separated it.
 */
export declare function removalRange(text: string, sentence: PromptSentence): TextRange;
/** Ordered edits whose removals no longer overlap; a run of removals to the end of a line takes the space before it. */
export declare function orderEdits<T extends TextEdit>(text: string, edits: readonly T[]): T[];
export declare function applyEdits(text: string, edits: readonly TextEdit[]): string;
/** A rule at the end of a prompt: the form its last line uses, or a bullet. */
export declare const appendSentence: (text: string, sentence: string) => string;
export declare function appendSentences(text: string, sentences: readonly string[]): string;
/**
 * The same sentence in another version of the text: by its exact words and which
 * occurrence of them it was. Null when it is gone.
 */
export declare function rebaseRange(before: string, after: string, range: TextRange): TextRange | null;
/** The sentence without its closing punctuation: the words underlined when a check names none. */
export declare function withoutFinalPunctuation(text: string, sentence: TextRange): TextRange;
/** One line that says what a skill is for: its front matter description, else its first sentence. */
export declare function skillSummary(text: string): string;
/** The language a prompt is written in, as far as its letters tell. */
export declare function promptLocale(text: string): string | null;
/** The sentences of a text as they read. */
export declare const sentenceTexts: (text: string) => string[];
/** What a span selects of the given sentences, as its quote is written; null when it does not fit them. */
export declare function spanQuote(sentences: ReadonlyArray<string | null>, span: Pick<PromptSpan, 'from' | 'to'>): string | null;
export declare const spanMatches: (sentences: ReadonlyArray<string | null>, span: PromptSpan) => boolean;
/** The span over whole sentences of the original. */
export declare function sentenceSpan(text: string, first: number, last?: number): PromptSpan | null;
/** Whether a span covers each of its sentences whole. */
export declare const wholeSentences: (sentences: ReadonlyArray<string | null>, span: PromptSpan) => boolean;
/** Where an original-language span lies in the text. */
export declare function spanRange(text: string, span: Pick<PromptSpan, 'from' | 'to'>): TextRange | null;
/** Two decisions meet when their words do; across languages, when they share a sentence. */
export declare function spansOverlap(a: PromptSpan | null, b: PromptSpan | null): boolean;
type Alias = ReadonlyArray<string | null> | ((index: number, other: string) => boolean);
export interface SentencePairing {
    /** For each sentence of the base: the sentence of the new text that stands for it, or null when it is gone. */
    toNew: Array<{
        index: number;
        same: boolean;
    } | null>;
    /** Sentences of the new text that stand for none of the base. */
    added: number[];
}
/** Which sentence became which: equal ones by order, the rest in the gaps between them, one to one. */
export declare function pairSentences(base: readonly string[], next: readonly string[], alias?: Alias): SentencePairing;
/**
 * The sentences of an edited text, cut where the prompt cuts them: a translation that itself reads as
 * several sentences stays one while the person left it as it was.
 */
export declare function draftSentences(text: string, shown: ReadonlyArray<string | null>): PromptSentence[];
/** What a draft did to each sentence of its base. */
export declare function draftChanges(pairing: SentencePairing): Pick<PromptDraft, 'changed' | 'added'>;
/** The whole text in a translation: every sentence in place, untranslated ones in the original. */
export declare function renderTranslation(text: string, sentences: ReadonlyArray<string | null>): string;
/**
 * The smallest ordered edits that turn one text into the other, cut at sentences:
 * everything between two kept sentences that differs is one edit.
 */
export declare function diffText(base: string, next: string): TextEdit[];
export {};
