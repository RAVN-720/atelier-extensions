import type Database from 'better-sqlite3';
import type { StoredPrompt } from './workflow-contracts';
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
