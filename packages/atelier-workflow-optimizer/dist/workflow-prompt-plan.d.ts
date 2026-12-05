import type { PromptChoice, PromptDecision, PromptDestination, PromptIssue, PromptMoveTarget, PromptProposal } from './shared/contracts/workflow-prompts';
/**
 * 優化, without its model: start from the draft, carry out the decisions, handle
 * the findings nobody touched, and say what a model has to write. Its answers
 * come back by item id and are checked here, so text outside the sentences an
 * item names cannot change. Everything happens on one working text: the prompt, or
 * the draft with its sentences in the original. Pure (docs/workflow-prompts.md).
 */
/** What the model is asked for. Every item names the only sentences it may write. */
export type PlanItem = {
    id: string;
    kind: 'rewrite';
    sentence: number;
    text: string;
    reason: string;
} | {
    id: string;
    kind: 'instruct';
    sentences: number[];
    quote: string;
    instruction: string;
} | {
    id: string;
    kind: 'whole';
    sentences: number[];
    instruction: string;
}
/** A sentence edited in the reader's language, to be written back in the original's. */
 | {
    id: string;
    kind: 'carry';
    sentence: number;
    text: string;
    shown: string;
    edited: string;
} | {
    id: string;
    kind: 'carry_new';
    edited: string;
}
/** A heading or the head of a table edited in the reader's language; `text` is null for a new one. */
 | {
    id: string;
    kind: 'carry_line';
    text: string | null;
    edited: string;
}
/** Words selected in the translation: which words of the original say them, and, for an edit, what replaces those. */
 | {
    id: string;
    kind: 'locate';
    sentence: number;
    text: string;
    shown: string;
    words: string;
    edited: string | null;
};
export declare class PlanError extends Error {
}
export interface PlanInput {
    text: string;
    issues: readonly PromptIssue[];
    decisions: readonly PromptDecision[];
    /** `shown` is the draft's language as the person read it, per sentence. */
    draft: {
        text: string;
        locale: string | null;
        shown: ReadonlyArray<string | null>;
        savedAt?: number;
    } | null;
    kept: (sentence: string) => boolean;
    destinations: readonly PromptDestination[];
    resolve: (target: PromptMoveTarget & {
        isNew?: boolean;
    }) => (PromptMoveTarget & {
        mode: 'write' | 'handover';
    }) | null;
    /** Why a place cannot take these sentences, or null. */
    refuses: (target: PromptMoveTarget, sentences: readonly string[]) => string | null;
    translations: (locale: string) => ReadonlyArray<string | null>;
    /** A step and a skill always have text: what happens by itself leaves them some. */
    needsText?: boolean;
    /**
     * Whether every run that receives the prompt still holds a rule that leaves it (for `target`, or for
     * nowhere), given the sentences the prompt keeps and how often.
     */
    reaches: (rule: string, kept: ReadonlyMap<string, number>, target: PromptMoveTarget | null) => boolean;
}
export interface PlanResult {
    text: string;
    edits: PromptProposal['edits'];
    /** `sentence`: the whole sentence the quote is part of. */
    handovers: Array<PromptProposal['handovers'][number] & {
        sentence: string;
    }>;
    moves: Array<{
        quote: string;
        target: PromptMoveTarget;
    }>;
    /** Sentences the person keeps as they are. */
    kept: string[];
    /** Translations the person wrote themselves, by the original sentence they became. */
    written: Array<{
        sentence: string;
        text: string;
        locale: string;
    }>;
    /** Rules taken out or moved without a decision about them; applying checks again that every run still holds them. */
    leaving: Array<{
        rule: string;
        target: PromptMoveTarget | null;
    }>;
    /** What was not carried out, or not in full. A decision named here stays held. */
    skipped: PromptProposal['skipped'];
    /** Why the first answer or decision was not carried out, if one was not. */
    unusable: string | null;
    /** Draft sentences that could not be carried back, with the sentence of the new text they belong to (null = the whole prompt). */
    leftover: PlanLeftover[];
    /** For each sentence of the prompt, the ones of the new text that stand for it: where what stays held goes. */
    standing: Array<[first: number, last: number] | null>;
    /** Earlier decisions the draft took the place of, with the sentences of the prompt it left them. */
    superseded: Record<string, number[]>;
    /** Decisions that were answered but stay held until the person has seen the result. */
    answered: string[];
    /** What of a translated draft stays a draft, with its sentences in the original. */
    draft: {
        text: string;
        locale: string;
    } | null;
}
export interface PlanLeftover {
    sentence: number | null;
    choice: PromptChoice;
}
export declare class PromptPlan {
    private readonly input;
    readonly items: PlanItem[];
    /** What the numbers of the items count in. */
    readonly work: string;
    private readonly sentences;
    private readonly cells;
    /** Which cell stands for a sentence of the prompt. */
    private readonly cellOf;
    private readonly keeps;
    private readonly handovers;
    private readonly moves;
    private readonly owners;
    private readonly carried;
    private readonly leaving;
    /** What is taken back, by op. */
    private readonly off;
    private readonly failed;
    /** Decisions carried out, but not in full. */
    private readonly partly;
    /** Decisions in the reader's language that the answer wrote without their own place. */
    private readonly answered;
    /** Earlier decisions about words the draft changed afterwards. */
    private readonly superseded;
    private readonly skipped;
    /** Findings nobody decided that are not handled automatically. */
    private readonly left;
    private readonly leftover;
    /** Sentences edited in the translation that a later decision settles. */
    private readonly overridden;
    private readonly lines;
    /** Instructions about sentences, until it is known which meet in one. */
    private readonly asked;
    private readonly issuesAt;
    constructor(input: PlanInput);
    /** The draft with its sentences in the original: what it changed outside sentences is in it word for word. */
    private onDraft;
    private linesOf;
    private item;
    private opOf;
    private fail;
    /** What was written on a change does not outlive it. */
    private drop;
    private decide;
    /** One item for the sentences that instructions share, about the text the exact decisions leave; one for the prompt as a whole. */
    private instructions;
    /** The sentences by the numbers the items name, as the exact decisions leave them. */
    numbered(): string[];
    private later;
    private supersede;
    /** A decision about a sentence the draft removed: a later one wins where it can, an earlier one gave way. */
    private onRemoved;
    /** Where a decision lands in a sentence the draft changed, in order of time. */
    private onChanged;
    private destination;
    /** Take words out of a sentence: deleted, moved, or handed over and left. */
    private take;
    private automatic;
    /** What the prompt keeps, as it stands now, and how often. */
    private keptTexts;
    /** A cell as everything that was not taken back leaves it; null = gone. */
    private compose;
    /** A cell after the edits, deletions and moves that name their words. */
    private exact;
    /**
     * Read the model's reply. An answer that belongs to no item refuses the whole reply; one
     * that is missing or unusable skips its item: the finding stays, the decision stays held.
     */
    accept(reply: string): void;
    private skip;
    private answer;
    /** One sentence of an instruction's answer. What the person asks for goes before what would happen by itself. */
    private rewrite;
    private exactOps;
    /** An answer about a sentence that also has exact decisions keeps what they say and brings nothing back. */
    private spoils;
    private withPart;
    /**
     * Whether the text can stand for a sentence in at most `most` sentences, with its neighbours still there. What
     * edits do to sentences further away, or to each other, is checked once for all of them (`together`).
     */
    private fits;
    /** `fits`, as one sentence in the original's own form: no marker of its own, and lines only where the original has them. */
    private oneSentence;
    private locate;
    /** Take back one thing the plan would do, and say why. */
    private back;
    /** Moves to one place go together, the person's first: what it cannot take any more stays where it is. */
    private places;
    /** What leaves by itself is checked once more against the finished text: a sentence it relied on may have left or changed too. */
    private recheck;
    /** A new heading that was not carried leaves a blank line only where its neighbours would run together without one. */
    private tidy;
    /** Sentences that do not read in the finished text as they have to. */
    private missing;
    /** Every edit fits on its own; together they still have to leave each untouched sentence as it was. */
    private together;
    /** Words that are still in the sentence did not move; words that are not there any more cannot be handed over from it. */
    private stillThere;
    /** The sentences a cell has to read as in the finished text. */
    private readAs;
    /** The working text with everything that was not taken back. */
    private finished;
    /** The result as a draft that still says, in the reader's language, the headings that could not be carried back; null when all were. */
    private keptDraft;
    result(): PlanResult;
    /** The sentences of the finished text each cell became. */
    private standings;
    /** Draft sentences that could not be carried back, with the sentence that stands there now. */
    private held;
    /** What of an earlier decision the draft left as it was. */
    private gaveWay;
}
/** One prompt for every item; the answer is a JSON array by item id. */
export declare function planPrompt(input: {
    text: string;
    numbered?: readonly string[];
    locale: string | null;
    kind: string;
    items: readonly PlanItem[];
    kept: readonly string[];
    neighbours: string;
}): string;
