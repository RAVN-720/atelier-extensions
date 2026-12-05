import { type PlanResult } from './workflow-prompt-plan';
export interface ProposalControls {
    breathe(): Promise<void>;
    stillRunning(): boolean;
    runModel(prompt: string): Promise<string>;
}
export type ProposalGeneration = {
    state: 'ready';
    result: PlanResult;
} | {
    state: 'failed';
    error: string;
} | {
    state: 'dismissed';
};
export declare function activate(context: {
    features: {
        register<T extends object>(id: string, feature: T): void;
    };
}): void;
