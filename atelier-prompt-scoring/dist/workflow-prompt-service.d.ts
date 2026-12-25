import type Database from 'better-sqlite3';
import type { Decide } from './contracts';
import { type ConfirmJudge, type RequestBudget } from './prompt-scorer';
import { type PlaceCalibration } from './workflow-prompt-calibration';
import { type PassStop, type PlaceJudge, type PromptScoreDeps } from './workflow-prompt-score';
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
        readonly tickMs: 60000;
        readonly wakeMs: 1500;
        readonly settleMs: 60000;
        readonly retryMs: number;
        readonly perPass: 4;
        readonly triedPerPass: number;
        readonly corpusMs: number;
        /** Requests of the day left to the corpus scorer: by the queue, and by a prompt someone is looking at. */
        readonly reserve: 20;
        readonly viewedReserve: 5;
        readonly placeCallsPerDay: 6;
        readonly confirmCallsPerDay: 6;
        /** A prompt that could not be finished waits this long, then twice that, up to a day; without a lane to ask, always this long. */
        readonly attemptMs: number;
        readonly attemptMaxMs: number;
        readonly laneMs: number;
        /** Refused requests in a row before the service itself waits. */
        readonly failuresInARow: 2;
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
