import { type ConfirmJudge, type LayerChoice, type TokenLimit } from './prompt-scorer';
import { type BlockKind, type Corpus, type CorpusBlock, type Placement, type RunKind } from './prompt-corpus';
import type { Decide } from './contracts';
/**
 * Calibration fixtures: frozen rule texts with known verdicts, so later fixes to the live instructions
 * leave them unchanged. Unit tests score them with a fake `decide`; `promptScore.calibrate` asks Jev and
 * the second judge the same questions, searching each contradiction against a live bundle, and records
 * the cascade's recall. Contradiction, layering and duplication fixtures are known positives; precision
 * fixtures are rule pairs that can be followed together. Clarity fixtures distinguish one rule with cases
 * or a list from rules on unrelated subjects; section fixtures are judged item by item with the section
 * as context, as a score run asks them.
 *
 * The package ships a synthetic set about example projects. A host calibrates against its own audit set
 * when a profile package contributes `calibrationFixtures` for this extension (same shape as
 * CALIBRATION_FIXTURES); see README.md. Protected measurement code (OWNER_METRIC_PATHS).
 */
/** `label`: the live block's label, so a fixture unit's `where` reads as the live one does. */
export interface FixtureText {
    block: string;
    kind: BlockKind;
    label: string;
    source: string;
    placement: Placement;
    reaches: RunKind[];
    text: string;
}
type Verdict = 'clear' | 'several_rules_in_one';
export interface CalibrationFixtures {
    /** `run`: the kind of live bundle whose units are the distractors. */
    contradictions: ReadonlyArray<{
        id: string;
        run: RunKind;
        a: FixtureText;
        b: FixtureText;
    }>;
    layering: ReadonlyArray<{
        id: string;
        expected: LayerChoice;
        unit: FixtureText;
    }>;
    duplication: ReadonlyArray<{
        id: string;
        texts: ReadonlyArray<FixtureText>;
    }>;
    /** `where` selects the project-routing clarity question. */
    clarity: ReadonlyArray<{
        id: string;
        expected: Verdict;
        text: string;
        where?: string;
    }>;
    /** A whole section in the global file; `expected` holds one verdict per item, in order. */
    sections: ReadonlyArray<{
        id: string;
        expected: ReadonlyArray<Verdict>;
        text: string;
    }>;
    /** Rules that can be followed together; `a` and `b` with the same `block` sit in one block. */
    precision: ReadonlyArray<{
        id: string;
        expected: 'none';
        a: FixtureText;
        b: FixtureText;
    }>;
}
/** The default corpus is expanded by rust/audit.rs before packaging. */
export declare const CALIBRATION_FIXTURES: CalibrationFixtures;
/**
 * The set to calibrate against: the profile's `calibrationFixtures` when it holds every fixture list,
 * else the shipped synthetic set. Entries are not validated further; a malformed set fails the run.
 */
export declare function calibrationFixtures(profile?: Readonly<Record<string, unknown>>): CalibrationFixtures;
/**
 * The fixtures as a corpus: each frozen fixture is a separate section in its block. A Review node's goal repeats
 * the shared Review texts and gets the review-delta note, as a live Review stage does.
 */
export declare function calibrationCorpus(extra?: CorpusBlock[], fixtures?: CalibrationFixtures): Corpus;
/** Each expected positive as a scorer cache key, for fakes and for the live calibration. */
export declare function calibrationExpectations(fixtures?: CalibrationFixtures): {
    contradictions: {
        id: string;
        run: RunKind;
        key: string;
        a: string;
        b: string;
    }[];
    layering: {
        id: string;
        key: string;
        text: string;
        expected: "project" | "routing" | "task" | "global_always" | "atelier_core" | "chat_only" | "stage_all" | "one_stage" | "on_demand_doc";
    }[];
    duplication: {
        id: string;
        key: string;
        a: string;
        b: string;
    }[];
    clarity: {
        id: string;
        text: string;
        expected: string;
        where: string | undefined;
        section: string | undefined;
    }[];
    precision: {
        id: string;
        key: string;
        a: string;
        b: string;
        expected: "none";
    }[];
};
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
/**
 * Asks Jev every fixture question once, uncached and outside the daily budget, one question per request, then
 * sends every pair Jev calls `contradicts` to the second judge (`confirm`; null confirms nothing), as a score pass
 * does. A contradiction counts toward recall when both judges say `contradicts` and its rule, searched against its
 * partner plus the units of the largest live bundle of its run kind (none without `live`) with the scorer's chunks
 * and remainder chain, picks the partner. A precision fixture passes when Jev answers its pair and the cascade does
 * not count it; the search is not asked, since in a score pass it only nominates pairs for these two judges.
 */
export declare function runCalibration(decide: Decide, now?: number, live?: Corpus, tokens?: TokenLimit, confirm?: ConfirmJudge | null, fixtures?: CalibrationFixtures): Promise<CalibrationResult>;
export {};
