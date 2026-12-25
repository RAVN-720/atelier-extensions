/**
 * Prompts of a workflow, its steps and the skills bound to them: the original
 * text, its score, the places at fault, and every way to change it. Shared by
 * the daemon handlers (`workflowPrompt.*`, `skill.*`) and the workflow pages.
 */
import type { LocaleTexts } from '../localized-text';
export declare const PROMPT_LAYER_KEYS: readonly ["global", "atelier", "project", "workflow", "step", "skill", "doc", "schema", "task", "routing"];
export declare const PROMPT_DIMENSION_KEYS: readonly ["contradiction", "layering", "duplication", "clarity", "length"];
export type PromptTargetKind = 'workflow' | 'step' | 'skill';
/** A skill is read inside one step: its findings depend on what else that run receives. */
export interface PromptTarget {
    kind: PromptTargetKind;
    id: string;
    nodeId?: string;
}
export type PromptLayerKey = (typeof PROMPT_LAYER_KEYS)[number];
export type PromptDimensionKey = (typeof PROMPT_DIMENSION_KEYS)[number];
export type PromptIssueKind = Exclude<PromptDimensionKey, 'length'>;
export interface PromptScoreView {
    total: number;
    dimensions: Record<PromptDimensionKey, number>;
    /** total < 80 or any dimension < 70 */
    optimizable: boolean;
    scoredAt: number;
}
/** One place at fault. Offsets are UTF-16 positions in the text of `rev`. */
export interface PromptIssue {
    id: string;
    kind: PromptIssueKind;
    start: number;
    end: number;
    /** The sentence that holds it, for hover and for sentence actions. */
    sentenceStart: number;
    sentenceEnd: number;
    /** Written in the reader's language. */
    reason: string;
    /** Where it belongs (layering) or what it collides with (contradiction, duplication). */
    target: {
        layer: PromptLayerKey;
        id: string | null;
        name: string | null;
        isNew: boolean;
    } | null;
    /** What `auto` does with it. */
    action: 'move' | 'rewrite' | 'delete';
    /** Whether 優化 handles it when nobody decides. False: it stays until a person does (another step, a skill only offered, a place kept elsewhere, a rule some run would lose). */
    auto: boolean;
}
/**
 * Any text the person selected, in either language, across sentences; a whole
 * sentence is a span too. Offsets are UTF-16 inside that sentence in that
 * language; `to` is exclusive. `locale` null = the original. `quote` is the
 * selected part of each sentence joined by one space. After a new revision a span
 * follows its own copy of the sentence, else the nearest one that reads the same; see `dropped`.
 */
export interface PromptSpan {
    from: {
        sentence: number;
        offset: number;
    };
    to: {
        sentence: number;
        offset: number;
    };
    locale: string | null;
    quote: string;
}
/** A place text can move to. A project's id is a project id, a routing or workflow id a workflow id. */
export interface PromptMoveTarget {
    layer: PromptLayerKey;
    id: string | null;
    name: string | null;
}
/**
 * `write`: 優化 writes it there. `handover`: the place is not kept by Atelier's
 * pages, or the caller may not write there (project rules and routing from a
 * phone); the text stays and applying files a task for the prompts owner.
 * A skill with a null id is a new one.
 */
export interface PromptDestination extends PromptMoveTarget {
    names?: LocaleTexts;
    mode: 'write' | 'handover';
}
/**
 * What the person decided about one place, held until 優化 runs: nothing changes
 * the prompt before that. A place without a decision is handled automatically.
 */
export type PromptChoice = 
/** Without a target it goes where the finding says. */
{
    kind: 'move';
    target?: PromptMoveTarget;
} | {
    kind: 'keep';
} | {
    kind: 'delete';
}
/** `locale` null = written in the original; else in the reader's language, and 優化 carries it back into the original. */
 | {
    kind: 'edit';
    text: string;
    locale: string | null;
} | {
    kind: 'instruct';
    instruction: string;
};
export interface PromptDecision {
    id: string;
    /** The finding it answers; null = text the person selected, or the whole prompt. */
    issueId: string | null;
    /** What it is about, filled in for a finding too; null = the whole prompt (`instruct`, or an `edit` whose place is gone). There may be several about the whole prompt. */
    span: PromptSpan | null;
    choice: PromptChoice;
    decidedAt: number;
    /** An edit whose place is gone (span null): the words it was about. Its text stays exactly as typed. */
    quote?: string;
    /** 優化 already wrote it, in words of its own: it stays until the person has seen the result and clears it, and is not asked again. */
    answered?: true;
}
/**
 * The person's free edit, held until 優化 runs. `locale` null = the original was
 * edited; else the whole translated text was, and 優化 carries the changed
 * sentences back. Findings stay listed against `rev`; `changed` says which
 * sentences of `rev` the person already handled.
 */
export interface PromptDraft {
    text: string;
    locale: string | null;
    /** Its version: it only grows, over every draft this prompt ever had. */
    savedAt: number;
    /** The revision it was written on; older than `rev` = someone else wrote meanwhile. */
    baseRev: number;
    /**
     * The text it was made on, for merging what was written meanwhile; `translated` is that text as the page
     * showed it in `locale` when the draft was first saved on it, null for a draft in the original.
     */
    base: {
        rev: number;
        text: string;
        translated: string | null;
        sentences?: Array<string | null>;
    };
    changed: Array<{
        sentence: number;
        kind: 'changed' | 'removed';
    }>;
    /** Sentences of the draft that answer none of `rev`. */
    added: number;
}
/**
 * The prompt in the reader's language, sentence by sentence. Display only: agents,
 * scores and digests use the original. Findings, decisions and proposals hang on
 * the sentence, so both languages show and change the same thing.
 */
export interface PromptTranslation {
    locale: string;
    state: 'fresh' | 'running' | 'failed' | 'off';
    /** Aligned with `sentences`; null = not translated, shown in the original. */
    sentences: Array<string | null>;
    /** By finding id: the words at fault inside the translated sentence; absent = the whole sentence. */
    issueRanges: Record<string, {
        start: number;
        end: number;
    }>;
}
export interface PromptView {
    target: PromptTarget;
    /** Canonical text, the only one agents receive. */
    text: string;
    rev: number;
    /** False for a script step, and for everything of a workflow whose graph a release pins: every write is refused. */
    editable: boolean;
    /** Null until the first score; `stale` while a newer text waits for its score. */
    score: PromptScoreView | null;
    scoreState: 'fresh' | 'stale' | 'running' | 'off';
    issues: PromptIssue[];
    /** Sentence ranges, for hover and selection of any sentence. */
    sentences: Array<{
        start: number;
        end: number;
    }>;
    /** The original's language, as far as it can be told. */
    originalLocale: string | null;
    /** For the first preferred locale; null when the original already is in it. */
    translation: PromptTranslation | null;
    /** Steps that receive a skill; a change reaches all of them. */
    usedBy: Array<{
        nodeId: string;
        name: string;
        names: LocaleTexts;
    }>;
    /** Decisions waiting for the next 優化, against `rev`. */
    decisions: PromptDecision[];
    /** Decisions (deletions, moves, keeps) that went because their words are gone, and why, until `seeDropped`. What the person wrote never goes: an instruction becomes one about the whole prompt, an edit keeps its exact text without a place. */
    dropped: Array<{
        id: string;
        quote: string;
        choice: PromptChoice;
        reason: string;
        at: number;
    }>;
    /** The free edit waiting for the next 優化. */
    draft: PromptDraft | null;
    /** Every place text of this prompt could move to. */
    destinations: PromptDestination[];
    /** The change 優化 wrote that waits for the person, or the one being written. */
    proposal: PromptProposal | null;
}
export interface PromptProposal {
    id: string;
    baseRev: number;
    state: 'running' | 'ready' | 'failed' | 'stale';
    error: string | null;
    /**
     * Edits against the text of `baseRev`, in order, not overlapping; `decisionId` null = handled
     * automatically. A removal takes the sentence's bullet marker and line break too, so its range
     * starts before the sentence. `translated` is in the reader's locale, null until its translation
     * arrives: a proposal is ready without it, and `translation.state` says whether one is due.
     */
    edits: Array<{
        start: number;
        end: number;
        text: string;
        decisionId: string | null;
        issueId: string | null;
        movedTo: PromptIssue['target'];
        translated: string | null;
    }>;
    /** Sentences applying hands to the prompts owner as one task; they stay in the text. */
    handovers: Array<{
        quote: string;
        target: PromptMoveTarget;
        decisionId: string | null;
        issueId: string | null;
    }>;
    /**
     * What could not be carried out and why, in short: a finding nobody decided stays, a decision stays held
     * after applying, and a draft sentence that could not be carried back (both ids null) becomes a held decision; a heading or table head that could not stays a draft on the new revision.
     */
    skipped: Array<{
        decisionId: string | null;
        issueId: string | null;
        reason: string;
    }>;
    scoreBefore: number | null;
    scoreAfter: number | null;
    createdAt: number;
}
/** Who wrote something, in parts each reader's page puts together. `name` is a plain fallback (a person's, an owner's handle, an extension's). */
export interface PromptAuthor {
    kind: 'human' | 'agent' | 'extension';
    name: string | null;
    /** The step whose agent wrote it, as it was named then. */
    step: {
        name: string;
        names: LocaleTexts;
    } | null;
    /** The chat it was written in, and the task a step worked on. */
    chatTitle: string | null;
    taskTitle: string | null;
}
export interface SkillRevision {
    rev: number;
    /** 'r7', '擴充 1.2', '覆寫 r2' are composed by the client from these. */
    source: 'workspace' | 'extension' | 'override';
    extensionVersion: string | null;
    actor: PromptAuthor & {
        taskId: string | null;
    };
    createdAt: number;
    score: number | null;
    edits: Array<{
        kind: '+' | '-';
        text: string;
    }>;
}
export interface StepSkill {
    id: string;
    /** Empty for a skill no step uses (`create`, `list`). */
    nodeId: string;
    /** The code name agents use. */
    slug: string;
    names: LocaleTexts;
    icon: string;
    position: number;
    mode: 'required' | 'available';
    origin: 'workspace' | 'extension';
    extension: {
        id: string;
        name: string;
        version: string;
    } | null;
    overridden: boolean;
    /** The extension changed the original under an override. */
    extensionUpdate: {
        version: string;
    } | null;
    score: number | null;
    optimizable: boolean;
    contradiction: boolean;
    rev: number;
    addedBy: PromptAuthor & {
        at: number;
    };
    /** False where a release pins the workflow: every write is refused. */
    editable: boolean;
}
/** Everything the step graph and the step page need in one read. */
export interface WorkflowPromptOverview {
    workflowId: string;
    /** The workflow may change bindings, including when it has no skills yet. */
    editable: boolean;
    prompt: {
        score: number | null;
        optimizable: boolean;
    };
    steps: Array<{
        nodeId: string;
        score: number | null;
        optimizable: boolean;
        skills: StepSkill[];
    }>;
}
/** Every write names the revision it read; a newer one answers `conflict` with the current view. */
/** `note` says what the write could not do for the person (a filed task an undo leaves open). */
export type PromptWriteResult = {
    ok: true;
    view: PromptView;
    note?: string;
} | {
    ok: false;
    conflict: true;
    view: PromptView;
};
/** Every call that answers a view takes the reader's `locales`, so the answer carries the translation it shows. */
export interface WorkflowPromptAPI {
    overview(input: {
        workflowId: string;
    }): Promise<WorkflowPromptOverview>;
    view(input: {
        target: PromptTarget;
        locales?: string[];
    }): Promise<PromptView>;
    /**
     * Keep the free edit of the whole text until 優化; nothing changes the prompt. On a
     * newer revision the draft is still kept and the answer is a conflict whose view holds
     * both: the current text and the draft, with its older `baseRev`.
     * `expectedDraft` is the `savedAt` of the draft it replaces, null for none: another one is there (or none) and
     * nothing is changed, the answer a conflict whose view holds it. Without it the draft is replaced, whichever it is.
     * `baseSentences` carries the translated sentence snapshot the reader edited; refreshed cache entries cannot replace it.
     * The same requestId answers as it did first, for an answer that was lost.
     */
    saveDraft(input: {
        target: PromptTarget;
        text: string;
        locale: string | null;
        baseSentences?: Array<string | null>;
        expectedRev: number;
        expectedDraft?: number | null;
        requestId: string;
        locales?: string[];
    }): Promise<PromptWriteResult>;
    /** Always discards, whatever revision the draft was written on; `expectedRev` is accepted and not compared. Saving a draft again with the current revision rebases it. */
    discardDraft(input: {
        target: PromptTarget;
        expectedRev?: number;
        expectedDraft?: number | null;
        requestId: string;
        locales?: string[];
    }): Promise<PromptView | {
        ok: false;
        conflict: true;
        view: PromptView;
    }>;
    /**
     * Record, replace or clear (`choice: null`) a decision; never changes the prompt. With `decisionId` exactly that
     * one is replaced (the new one has a new id; a null span or issueId keeps its own) or cleared, whatever the words
     * meet. Without, a decision about words or a finding replaces the ones it overlaps, and one about the whole
     * prompt (both null) is added; clearing then needs the id unless there is only one.
     */
    decide(input: {
        target: PromptTarget;
        issueId: string | null;
        span: PromptSpan | null;
        decisionId?: string;
        choice: PromptChoice | null;
        expectedRev: number;
        requestId: string;
        locales?: string[];
    }): Promise<PromptWriteResult>;
    /** 優化: start from the draft, carry out every decision, handle the findings nobody touched automatically, and leave a proposal. It reads all of them when its turn comes: runs wait for each other. With no decision at all, everything is automatic. Returns at once. */
    optimize(input: {
        target: PromptTarget;
        expectedRev: number;
        requestId: string;
        locales?: string[];
    }): Promise<PromptView>;
    /**
     * Apply the proposal as one revision (always a new one, so undo names it); moved sentences land on
     * the other side in the same transaction. A rule that would now be lost makes it a conflict and the
     * proposal `stale` with the reason.
     */
    applyProposal(input: {
        target: PromptTarget;
        proposalId: string;
        expectedRev: number;
        requestId: string;
        locales?: string[];
    }): Promise<PromptWriteResult>;
    /** The person has seen these dropped decisions. */
    seeDropped(input: {
        target: PromptTarget;
        ids: string[];
        requestId: string;
        locales?: string[];
    }): Promise<PromptView>;
    /** Drop the proposal; decisions stay. */
    dismissProposal(input: {
        target: PromptTarget;
        proposalId: string;
        requestId: string;
        locales?: string[];
    }): Promise<PromptView>;
    /** Undo the write that produced `rev`, on both sides of a move. */
    undo(input: {
        target: PromptTarget;
        rev: number;
        requestId: string;
        locales?: string[];
    }): Promise<PromptWriteResult>;
}
export interface SkillAPI {
    /** The workflow's own skills and the ones extensions offer, bound or not. */
    list(input: {
        workflowId: string;
    }): Promise<StepSkill[]>;
    create(input: {
        workflowId: string;
        slug: string;
        text: string;
        names?: LocaleTexts;
        icon?: string;
        requestId: string;
    }): Promise<StepSkill | {
        conflict: true;
    }>;
    bind(input: {
        nodeId: string;
        skillId: string;
        mode?: StepSkill['mode'];
        position?: number;
        expectedMode?: StepSkill['mode'] | null;
        requestId: string;
    }): Promise<WorkflowPromptOverview>;
    unbind(input: {
        nodeId: string;
        skillId: string;
        expectedMode?: StepSkill['mode'] | null;
        requestId: string;
    }): Promise<WorkflowPromptOverview>;
    revisions(input: {
        skillId: string;
    }): Promise<SkillRevision[]>;
    revert(input: {
        skillId: string;
        rev: number;
        expectedRev: number;
        requestId: string;
        locales?: string[];
    }): Promise<PromptWriteResult>;
    /** 留著覆寫／改用新版／合併 */
    resolveExtensionUpdate(input: {
        skillId: string;
        choice: 'keep' | 'adopt' | 'merge';
        expectedRev: number;
        requestId: string;
        locales?: string[];
    }): Promise<PromptWriteResult>;
}
