import type { PromptDraft, PromptSpan } from './contracts/workflow-prompts';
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
export interface PromptLine extends TextRange {
    kind: 'heading' | 'header';
    lineStart: number;
    lineEnd: number;
}
export interface HiddenRegion extends TextRange {
    kind: 'frontmatter' | 'code' | 'comment';
}
export declare const frontMatter: (text: string) => {
    end: number;
    body: string;
} | null, promptLines: (text: string) => PromptLine[], hiddenLines: (text: string) => string[], hiddenRegions: (text: string) => HiddenRegion[], promptSentences: (text: string) => PromptSentence[], sentenceAt: (sentences: readonly PromptSentence[], range: TextRange) => PromptSentence | null, removalRange: (text: string, row: PromptSentence) => TextRange, orderEdits: <T extends TextEdit>(text: string, edits: readonly T[]) => T[], applyEdits: (text: string, edits: readonly TextEdit[]) => string, appendSentence: (text: string, sentence: string) => string, appendSentences: (text: string, sentences: readonly string[]) => string, rebaseRange: (before: string, after: string, range: TextRange) => TextRange | null, withoutFinalPunctuation: (text: string, row: TextRange) => TextRange, skillSummary: (text: string) => string, promptLocale: (text: string) => string | null;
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
/** Keep decision text on the host. Rust returns the ordered membership of
 * each group as indices into the original list, never a copy of the prose. */
export declare function instructionGroups<T>(rows: readonly {
    decision: T;
    sentences: number[];
}[]): {
    asked: T[];
    sentences: Set<number>;
}[];
export {};
