import type { PromptDraft, PromptSpan } from './contracts/workflow-prompts';
import { type PromptSentence, type TextEdit, type TextRange } from './prompt-text';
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
/** Pairs of equal sentences, in order on both sides; a sentence of `a` may also read as its alias. */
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
