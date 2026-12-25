import type Database from 'better-sqlite3';
import type { Decide } from './contracts';
import { type ConfirmJudge, type RequestBudget } from './prompt-scorer';
import { type PlaceCalibration, type PassStop, type PlaceJudge, type PromptScoreDeps } from './workflow-prompt-score';
import type { WorkflowPromptHost, PromptModel, PromptKind, StoredPrompt, ProposalRow } from './contracts';
export declare const VIEWED_MS: number;
export declare const viewedPrompts: Map<string, number>;
export declare const policy: {
    judge: {
        available: boolean;
    };
    scoringNow: Set<string>;
    noteViewed(key: string, now?: number): boolean;
    scorable(db: Database.Database, prompt: StoredPrompt, { workflowId, nodeId }: {
        workflowId: string | null;
        nodeId: string | null;
    }): boolean;
};
export interface ScoreJob {
    kind: PromptKind;
    id: string;
    readonly prompt: StoredPrompt;
    nodeId: string | null;
    proposal: ProposalRow | null;
    viewed: boolean;
    inputSha: string;
}
export declare function createWorkflowPromptService(host: WorkflowPromptHost): {
    PROMPT_SERVICE: {
        readonly tickMs: number;
        readonly wakeMs: number;
        readonly settleMs: number;
        readonly retryMs: number;
        readonly perPass: number;
        readonly triedPerPass: number;
        readonly corpusMs: number;
        readonly reserve: number;
        readonly viewedReserve: number;
        readonly placeCallsPerDay: number;
        readonly confirmCallsPerDay: number;
        readonly attemptMs: number;
        readonly attemptMaxMs: number;
        readonly laneMs: number;
        readonly failuresInARow: number;
        readonly backoffMs: number;
    };
    sharedBudget: (db: Database.Database, now: number, reserve?: number) => RequestBudget;
    placeJudge: (db: Database.Database, now: number, run?: PromptModel) => PlaceJudge;
    contradictionJudge: (db: Database.Database, now: number, run?: PromptModel, stop?: PassStop) => ConfirmJudge;
    latestPlaceCalibration: (db: Database.Database) => PlaceCalibration | null;
    layeringCounts: (db: Database.Database) => boolean;
    calibratePlaces: (db: Database.Database, decide?: Decide, run?: PromptModel, now?: number) => Promise<PlaceCalibration>;
    scoreQueue: (db: Database.Database, now?: number, passOnly?: boolean) => ScoreJob[];
    runScoreJob: (job: ScoreJob, deps: PromptScoreDeps, now?: number) => Promise<boolean>;
    scorePass: (db: Database.Database, now?: number, deps?: PromptScoreDeps, queue?: readonly ScoreJob[]) => Promise<number>;
    startWorkflowPromptService: () => () => void;
};
