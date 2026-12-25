import type Database from 'better-sqlite3';
import type { Corpus } from './prompt-corpus';
import type { PointerChecks, TokenLimit } from './prompt-scorer';
interface ChoiceQuestion {
    type: 'choice';
    instructions: string;
    criteria: Record<string, unknown>;
}
export type Decide = (input: {
    state: unknown;
    questions: Record<string, ChoiceQuestion>;
}) => Promise<Record<string, string>>;
export interface CalibrationResult {
    at: number;
    /** Audit contradictions both Jev's pair question and the second judge call `contradicts`. */
    contradictions: {
        found: number;
        total: number;
    };
    /** Audit contradictions both judges confirm and the search picks out among live distractors. */
    recall: {
        found: number;
        total: number;
    };
    layering: {
        found: number;
        total: number;
    };
    duplication: {
        found: number;
        total: number;
    };
    /** Clarity fixtures Jev answers with the expected verdict; `failed` lists the ids. */
    clarity: {
        passed: number;
        total: number;
        failed: string[];
    };
    /** Precision fixtures Jev answers and the cascade does not count as a contradiction; `failed` lists the ids. */
    precision: {
        passed: number;
        total: number;
        failed: string[];
    };
    /** Below 2 of 3 contradictions, contradiction judging moves to the owner's weekly Claude pass (docs/prompts-owner.md). */
    contradictionJudge: 'jev' | 'weekly_claude_pass';
    /** Jev requests. */
    requests: number;
    /** Second judge calls. */
    confirmCalls: number;
}
export interface PromptScoreRun {
    id: string;
    trigger: string;
    scorerVersion: string;
    date: string;
    scores: Record<string, unknown>;
    findings: unknown[];
    globalHashes: Record<string, string>;
    rulesLost: number;
    partial: boolean;
    requests: number;
    startedAt: number;
    finishedAt: number;
}
export interface PromptScoreWrite extends PromptScoreRun {
    unitsJson: string;
    keepUnitsRuns: number;
}
export interface PromptScoreHost<DB extends object> {
    database(): DB;
    ownerTimeZone: string;
    ownerDateOf(now: number): string;
    enabled(): boolean;
    defaultDecide(): Decide | null;
    decide: Decide;
    confirmAllowed(now: number): boolean;
    confirm(prompt: string): Promise<string>;
    corpus(db: DB): Promise<Corpus>;
    pointers(corpus?: Corpus): Promise<PointerChecks>;
    readState<T>(db: DB, key: string): T | null;
    writeState(db: DB, key: string, value: unknown): void;
    getRun(db: DB, id: string): PromptScoreRun | null;
    latestRun(db: DB): PromptScoreRun | null;
    previousUnits(db: DB, runId: string): string | null;
    ranDaily(db: DB, day: string): boolean;
    writeRun(db: DB, run: PromptScoreWrite): void;
    getVerdict(db: DB, kind: string, key: string, version: string): string | undefined;
    putVerdict(db: DB, kind: string, key: string, version: string, verdict: string, at: number): void;
    enqueue(db: DB, reason: string, at: number): void;
    pendingKey: string;
    bundleCommit(): string | null;
    sourceRepo(): Promise<string | null>;
    touchesCorpus(path: string): boolean;
}
import type { LocaleTexts } from './shared/contracts/workflow-prompts';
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
