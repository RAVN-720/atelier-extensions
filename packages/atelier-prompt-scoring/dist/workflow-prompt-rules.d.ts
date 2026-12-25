import type Database from 'better-sqlite3';
import { type SentenceForm } from '../dist/shared/prompt-text';
/**
 * Which sentences of a skill are rules: the one classification the page score, the
 * daily corpus and the judges use, so an explanation or an example is judged nowhere.
 */
export declare const WORKFLOW_PROMPT_SCORER_VERSION = "workflow-prompt-v1";
/** Characters of the corpus blocks a workflow page writes (prompt-scorer.ts BLOCK_BUDGETS). */
export declare const WORKFLOW_PROMPT_BUDGETS: {
    readonly workflow_prompt: 1500;
    readonly skill: 6000;
};
export type SentenceKind = 'rule' | 'explanation' | 'example' | 'quote' | 'pointer';
export declare const SENTENCE_KINDS: Record<SentenceKind, string>;
/** The corpus scorer's emphasis words (prompt-scorer.ts EMPHASIS), for the words at fault. */
export declare const EMPHASIS: RegExp;
/** What a sentence is, as far as its shape tells; null needs the judge. */
export declare function shapeOf(text: string, form: SentenceForm): SentenceKind | null;
/** A judged kind that counts as a rule; what the judge could not say counts too. */
export declare const countsAsRule: (verdict: string | undefined) => verdict is "unjudgeable" | "rule" | undefined;
/**
 * A skill's rule sentences, one a line, the way the page reads them. One the judge has not classified
 * stays out: binding a skill asks the corpus nothing before this service asked about it.
 */
export declare function skillRules(db: Database.Database, text: string, hash: (sentence: string) => string): string;
/** A rule that moves into a skill is one there too: it keeps its place in the daily score without being asked about again. */
export declare function noteSkillRules(db: Database.Database, sentences: readonly string[], hash: (sentence: string) => string, now?: number): void;
