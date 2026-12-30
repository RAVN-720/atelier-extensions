/** The rows of the layer map table in docs/agent-instructions.md, in order. A test keeps them in sync. */
export declare const PROMPT_LAYERS: readonly [{
    readonly key: "global";
    readonly name: "Global";
}, {
    readonly key: "system";
    readonly name: "Atelier system";
}, {
    readonly key: "project";
    readonly name: "Project";
}, {
    readonly key: "routing";
    readonly name: "Routing";
}, {
    readonly key: "stage";
    readonly name: "Stage";
}, {
    readonly key: "task";
    readonly name: "Task";
}];
export type PromptLayer = (typeof PROMPT_LAYERS)[number]['key'];
/** Where a unit actually sits; each maps to one layer of the map. */
export declare const PLACEMENT_LAYER: {
    readonly global_always: "global";
    readonly atelier_core: "system";
    readonly chat_only: "system";
    readonly stage_all: "system";
    readonly run_kind: "system";
    readonly stage_family: "stage";
    readonly project: "project";
    readonly doc: "project";
    readonly routing: "routing";
    readonly one_stage: "stage";
};
export type Placement = keyof typeof PLACEMENT_LAYER;
export type RunKind = 'chat' | 'stage' | 'owner' | 'subagent' | 'router';
/** Stands for "runs with no project" in `UnitScope.projects`. */
export declare const NO_PROJECT = ":none";
/** `projects` lists the projects whose runs the unit reaches (`NO_PROJECT` = runs with no project); absent means every project. */
export interface UnitScope {
    project?: string;
    projects?: readonly string[];
    workflow?: string;
    node?: string;
}
/** Block kinds; per-kind budgets live in the scorer. */
export type BlockKind = 'global_file' | 'header' | 'core' | 'chat_rules' | 'stage_rules' | 'system_note' | 'shared_goal' | 'node_goal' | 'node_role' | 'workflow_prompt' | 'skill' | 'project_rules' | 'description' | 'repo_file' | 'doc' | 'charter' | 'preamble';
export interface CorpusBlock {
    id: string;
    kind: BlockKind;
    label: string;
    source: string;
    file: string | null;
    text: string;
    placement: Placement;
    reaches: RunKind[];
    scope: UnitScope;
    /** A skill: its rule sentences, the only text units come from. The rest is read by the run and counted in the length, never judged. */
    rules?: string;
    /** Enclosing instruction context supplied by the runtime, without duplicating its body. */
    context?: Array<{
        text: string;
        source: string;
    }>;
    /** Previous homes of this text, used only to find retention candidates after a move. */
    previousSources?: string[];
}
export declare const PROJECT_DESCRIPTION_BLOCK = "routing:project:";
export interface CorpusUnit {
    hash: string;
    text: string;
    layer: PromptLayer;
    placement: Placement;
    /** `file:line`, `file#CONSTANT` or `db:<table>/<id>.<column>`; several when the same text sits in more than one block. */
    sources: string[];
    blocks: string[];
    files: Array<string | null>;
    reaches: RunKind[];
    scope: UnitScope;
    /** Where the unit sits, for the judge: each block's label and audience, `; `-joined, capped. */
    where: string;
    /** Source lineage; never displayed as a current source or counted as a duplicate. */
    previousSources?: string[];
    /** Stable source + heading path; chunks of one section share a key. */
    sections?: string[];
    /** Complete section text, once per source, for rules the prose parser omits (code, short commands). */
    retention?: Array<{
        text: string;
        source: string;
        section: string;
        context?: Array<{
            text: string;
            source: string;
        }>;
    }>;
    /** Original local rules for deterministic checks and loss snapshots, never clipped. */
    rules?: Array<{
        text: string;
        source: string;
    }>;
    /** Bullets, paragraphs and table rows as written, each judged for clarity on its own. Absent: the whole text is one item. */
    items?: Array<{
        text: string;
        source: string;
    }>;
}
/** One stage node's run: its scope and the system notes the ticket engine adds to it. */
export interface StageNodeRun {
    workflow: string;
    node: string;
    projects?: readonly string[];
    notes: string[];
}
/** The blocks one run receives together (block ids); contradictions are searched within these. */
export interface RunBundle {
    id: string;
    kind: RunKind;
    project: string | null;
    blocks: string[];
}
export interface UnavailableSource {
    key: 'repo' | 'global' | 'pointers';
    label: string;
    reason: string;
    host?: string;
    workerId?: string;
    /** Omitted for a whole origin; otherwise the source files whose rules must be held. */
    sources?: string[];
}
export interface Corpus {
    unavailable?: UnavailableSource[];
    blocks: CorpusBlock[];
    units: CorpusUnit[];
    globalHashes: Record<string, string>;
    bundles: RunBundle[];
    /** Worker label the global files were read from this run, set even when they were missing or unreadable. Undefined outside cloud mode. */
    globalHost?: string;
}
export declare const hashText: (text: string) => string;
export declare const sectionHash: (text: string, heading: string) => string;
export declare const normalizeUnit: (text: string) => string;
/** An item's text as one line, without its bullet marker. */
export declare const itemText: (text: string) => string;
/** Splits instruction text into units with the 1-based line each starts on. */
export declare function splitUnits(text: string): Array<{
    text: string;
    line: number;
}>;
/** Small enough for a pair plus question overhead at the 2k-token request floor, even in CJK. */
export declare const SECTION_CHAR_BUDGET = 600;
export interface SectionPiece {
    text: string;
    line: number;
    section: string;
    original?: string;
    context: Array<{
        text: string;
        line: number;
    }>;
    rules: Array<{
        text: string;
        line: number;
    }>;
    /** Clarity items starting in this piece; a cut item's fragments are items of their own. */
    items: Array<{
        text: string;
        line: number;
    }>;
}
/** Both readers share a compiled scorer, with independent memories and callbacks. */
export declare function scorerModule(): WebAssembly.Module;
/** Heading-delimited sections; oversized sections pack paragraphs, then lines, then whitespace/codepoints. */
export declare function splitSections(text: string): SectionPiece[];
/** Block entries shown in a unit's `where`; the rest are counted. */
export declare const WHERE_SHOWN = 3;
/** Units, merged by text and heading context: one rule sitting in several blocks keeps every source, the widest placement first. */
export declare function unitsOf(blocks: CorpusBlock[], repoRoot?: string | null): CorpusUnit[];
/** The projects whose runs a scope reaches; undefined means every project. */
export declare const reach: (scope: UnitScope) => readonly string[] | undefined;
/** Two units can collide only when one run receives both. */
export declare function sameRun(a: Pick<CorpusUnit, 'reaches' | 'scope'>, b: Pick<CorpusUnit, 'reaches' | 'scope'>): boolean;
/**
 * The blocks each kind of run receives together: one stage bundle per node and project it
 * runs for, one chat bundle per project (and no project), one per owner charter and per
 * subagent preamble. Linked docs, routing descriptions and the shared goals (already inside
 * node goals) are not loaded into a run as blocks of their own.
 */
export declare function runBundles(blocks: CorpusBlock[], nodes: StageNodeRun[], projects: string[]): RunBundle[];
