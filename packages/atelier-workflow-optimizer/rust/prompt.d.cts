import type { PromptIssue, PromptSpan, PromptMoveTarget } from '../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import type { PlanResult } from '../src/workflow-prompt-plan'
import type { PromptSentence, TextRange } from '../view/shared/prompt-spans'
export type { PromptSentence } from '../view/shared/prompt-spans'
export interface TextEdit extends TextRange { text: string }
export interface PromptLine extends TextRange { kind: 'heading' | 'header'; lineStart: number; lineEnd: number }
export interface HiddenRegion extends TextRange { kind: 'frontmatter' | 'code' | 'comment' }


export interface ProposalControls {
  breathe(): Promise<void>
  stillRunning(): boolean
  runModel(prompt: string): Promise<string>
}

export type ProposalGeneration = { state: 'ready'; result: PlanResult } | { state: 'failed'; error: string } | { state: 'dismissed' }
export declare function answerVerdict(edit: boolean, translated: boolean, increased: boolean,
  whole: boolean, groupSize: number, done: boolean): 0 | 1 | 2 | 3
export declare function fitsEdit(work: string, rows: readonly PromptSentence[], index: number, text: string,
  kind: 'instruction' | 'rewrite' | 'carry' | 'carry_new', edited?: string, part?: { from: number; to: number } | null): boolean
export declare function removalEnd(text: string, range: PromptLine, blank: boolean): number
export declare function sentenceTexts(text: string): string[]
export declare function sentenceSpan(text: string, first: number, last?: number): PromptSpan | null
export declare function spansOverlap(a: PromptSpan | null, b: PromptSpan | null): boolean
export declare function layoutKernel(): { ids: Map<string,number>; intern(word: string): number; guest: {

    heading(edited: boolean, header: boolean, word: number): void
    promoted(word: number): void
    headings(): void
    line_home(index: number): number
    hidden(edited: boolean, id: number): void
    hidden_delta(): number
    draft_row(state: number, delta: number, same: boolean, line: boolean, hasBase: boolean, known: boolean): number
    draft_readable(state: number, delta: number, original: number): boolean
    position(edited: boolean, start: number, kind: number, home: number): void
    same_homes(): boolean
}}
export declare function readPositions(final: string, count: number, read: (index: number) => string[], standing?: Array<[number, number] | null>): number
export declare function exposesHiddenText(hidden: readonly string[], next: readonly string[], lines: readonly ({ edited: string } | null)[], known: ReadonlySet<string | null>, heads: ReadonlySet<string>): boolean
export declare function draftCells(base: readonly string[], next: readonly string[], shown: ReadonlyArray<string | null> | null): Array<{base: number | null; state:'same'|'pending'|'draft'; edited:string}>
export declare function draftSentences(text: string, shown: ReadonlyArray<string | null>): PromptSentence[]
export declare function matches(text: string, words: string, mode: 'exact'|'fold'|'plain'): number
export declare function diffText(base: string, next: string): TextEdit[]
export declare function diffText<T extends { base:number|null; decisionId:unknown; issueId:unknown; movedTo:unknown }>(base: string, next: string, sentences: readonly PromptSentence[], cells: readonly T[]): (TextEdit & { cell:T|undefined })[]
export declare function supersededByOverlap<T extends {span:PromptSpan|null; decidedAt:number}>(decisions: readonly T[]): Set<T>
export declare function instructionGroups<T>(rows: readonly { decision: T; sentences: number[] }[]): Array<{ asked: T[]; sentences: Set<number> }>
export declare function proposal(phase:number, running:boolean, pending:boolean): string
export declare function limits(): { runsPerDay:number }
export declare function pairSentences(base: readonly string[], next: readonly string[], alias?: ReadonlyArray<string | null> | ((index: number, other: string) => boolean)): { toNew: Array<{ index: number; same: boolean } | null>; added: number[] }
export declare function frontMatter(text: string): { end: number; body: string } | null
export declare function promptLines(text: string): PromptLine[]
export declare function hiddenLines(text: string): string[]
export declare function hiddenRegions(text: string): HiddenRegion[]
export declare function promptSentences(text: string): PromptSentence[]
export declare function sentenceAt(sentences: readonly PromptSentence[], range: TextRange): PromptSentence | null
export declare function removalRange(text: string, row: PromptSentence): TextRange
export declare function orderEdits<T extends TextEdit>(text: string, edits: readonly T[]): T[]
export declare function applyEdits(text: string, edits: readonly TextEdit[]): string
export declare function appendSentence(text: string, sentence: string): string
export declare function appendSentences(text: string, sentences: readonly string[]): string
export declare function rebaseRange(before: string, after: string, range: TextRange): TextRange | null
export declare function withoutFinalPunctuation(text: string, row: TextRange): TextRange
export declare function skillSummary(text: string): string
export declare function promptLocale(text: string): string | null

export declare function marked(text: string): boolean
export declare function columns(text: string): number
export declare function sameLinks(left: string, right: string): boolean
export declare function planGuide(): string

export declare function findingLinks(sentences: readonly PromptSentence[], issues: readonly PromptIssue[]): Uint32Array
export declare function automaticRewrite(table: boolean, count: number): number

export function composeParts(source: string, parts: readonly { from: number; to: number; text: string; op: string }[], off: ReadonlySet<string>): string | null

export function fitMoves(moves: readonly { op: string; target: PromptMoveTarget; quote: string }[], off: ReadonlySet<string>,
  refuses: (target: PromptMoveTarget, sentences: readonly string[]) => string | null, back: (op: string, reason: string) => void): void
export function fitEdits(ops: string[], off: Set<string>, blank: (on: boolean) => boolean, missing: () => number, back: (op: string) => void, validate: () => void): void
