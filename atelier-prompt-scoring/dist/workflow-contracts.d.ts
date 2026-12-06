import type Database from 'better-sqlite3';
import type { Decide } from './contracts';
import type { Corpus } from './prompt-corpus';
import type { PointerChecks, TokenLimit } from './prompt-scorer';
import type { LocaleTexts } from './shared/localized-text';
import type { PromptProposal } from './shared/contracts/workflow-prompts';
type Db = Database.Database;
export type PromptKind = 'workflow' | 'step' | 'skill';
export interface StoredPrompt {
    kind: PromptKind;
    id: string;
    text: string;
    rev: number;
    editable: boolean;
    pinned: boolean;
    workflowId: string | null;
}
export interface StepRow {
    id: string;
    name: string;
    kind: string;
    assignee_type: string;
    goal: string | null;
    output_schema: string | null;
    workflow_id: string;
    names: LocaleTexts;
}
export interface ScoreContext {
    workflowId: string;
    prompt: string;
    steps: Array<{
        id: string;
        assignee: string;
        goal: string;
        sha: string;
    }>;
    skills: Array<{
        nodeId: string;
        id: string;
        text: string;
    }>;
    sha: string;
    kept: Map<string, string[]>;
}
export interface ProposalRow {
    kind: PromptKind;
    target_id: string;
    id: string;
    node_id: string | null;
    base_rev: number;
    state: PromptProposal['state'];
    error: string | null;
    edits: string;
    handovers: string;
    moves: string;
    kept: string;
    decisions: string;
    leaving: string;
    skipped: string;
    leftover: string;
    score_before: number | null;
    score_after: number | null;
    created_at: number;
}
export type PromptModel = (input: {
    purpose: string;
    model: 'sonnet' | 'opus';
    prompt: string;
    timeoutMs: number;
    signal?: AbortSignal;
}) => Promise<string>;
interface Skill {
    id: string;
    slug: string;
    text: string;
    node_id: string;
}
export interface WorkflowPromptReadHost {
    contextOf(db: Db, prompt: StoredPrompt, nodeId?: string | null): {
        workflowId: string | null;
        nodeId: string | null;
    };
    isAgentStep(step: Pick<StepRow, 'assignee_type'>): boolean;
    keptSentences(db: Db, kind: PromptKind, id: string): Set<string>;
    stepsOf(db: Db, workflowId: string): StepRow[];
    readPrompt(db: Db, kind: PromptKind, id: string): StoredPrompt | null;
    requirePrompt(db: Db, target: {
        kind: PromptKind;
        id: string;
    }): StoredPrompt;
    sentenceSha(text: string): string;
    skillNames(db: Db, ids: readonly string[]): Map<string, LocaleTexts>;
    skillRow(db: Db, id: string): {
        slug: string;
    } | undefined;
    skillsOfNode(db: Db, id: string): Skill[];
    skillsOfWorkflow(db: Db, id: string): Skill[];
}
export interface WorkflowPromptHost extends WorkflowPromptReadHost {
    database(): Db;
    active(): boolean;
    ownerDateOf(now: number): string;
    readOwnerState<T>(db: Db, key: string): T | null;
    writeOwnerState(db: Db, key: string, value: unknown): void;
    decideWithJev: Decide;
    defaultDecide(): Decide | null;
    confirmAllowed(): boolean;
    instructionCorpus(db: Db): Promise<Corpus>;
    tokenLimit(db: Db): TokenLimit;
    promptServiceWake: {
        score(): void;
    };
    returnDaily(db: Db, name: string, now: number): void;
    runPromptModel: PromptModel;
    takeDaily(db: Db, name: string, limit: number, now: number): boolean;
    isBlocked(error: unknown): boolean;
    proposedText(db: Db, row: ProposalRow): string | null;
    contextInputSha(context: ScoreContext, kind: PromptKind, id: string, text: string, nodeId: string | null): string;
    scoreContexts(db: Db): Map<string, ScoreContext>;
    targetKey(kind: PromptKind, id: string, nodeId?: string | null): string;
    workflowPromptScoring(): boolean;
    pointerChecks(): Promise<PointerChecks>;
    changed(): void;
}
export {};
