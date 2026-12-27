import type { DesignMockMime, DesignMockStatus } from '@atelier-shared/contracts/design-mocks'
import type { AskUserResponseValues as ResponseValues } from '@atelier-shared/contracts/interactions'
import type { StageAttemptCapability } from '@atelier-shared/contracts/stage-capability'

/** A stored row of `task_design_mocks`; the host owns the table and the files. */
export interface MockRow {
  id: string; task_id: string; page: string; label: string | null; caption: string | null; path: string; source_path: string | null
  sha256: string; mime: DesignMockMime; width: number; height: number; bytes: number; status: DesignMockStatus
  proposal_id: string | null; request_key: string | null; node_id: string | null; visit_id: string | null; created_at: number; updated_at: number
}

/** Row filter; an omitted field matches every row, `proposalId: null` matches rows without a proposal. */
export interface MockQuery {
  taskId?: string
  id?: string
  page?: string | readonly string[]
  status?: DesignMockStatus
  proposalId?: string | null
}

export interface NewMock {
  taskId: string
  page: string
  label: string | null
  caption: string | null
  sourcePath: string | null
  /** The host stores its own protected copy, named by the bytes' sha256. */
  bytes: Buffer
  mime: DesignMockMime
  width: number
  height: number
  status: DesignMockStatus
  proposalId: string | null
  requestKey: string | null
  nodeId: string
  visitId: string
  now: number
}

export interface ProposalForm {
  taskId: string
  nodeId: string
  arrivedAt: number
  capability: StageAttemptCapability
  key: string
  title: string
  ariaLabel: string
  html: string
  css: string
}

export interface FormInteraction { id: string; status: string; response: ResponseValues | null; taskId: string | null }

export interface DesignMockHost {
  ValidationError: new (message: string, code?: string) => Error
  /** False until the host's schema has the design mock tables. */
  ready(): boolean
  /** Runs `work` in one immediate write transaction on the host connection (a savepoint when nested). */
  transaction<T>(work: () => T): T
  mocks(query: MockQuery): MockRow[]
  countMocks(taskId: string): number
  /** Copies the bytes into the task's protected directory and records the row. */
  insertMock(input: NewMock): MockRow
  /** Deletes these rows of the task and every file of the task no remaining row points at. */
  deleteMocks(taskId: string, ids: readonly string[]): void
  promoteMock(taskId: string, id: string, now: number): void
  /** The protected copy's bytes; null when the file is gone. */
  readMockFile(taskId: string, id: string): Buffer | null
  /** Stores the page/field map of a proposal form (JSON). */
  saveProposal(input: { id: string; taskId: string; pages: unknown; now: number }): void
  /** The stored page/field map, or null when the proposal is unknown or unreadable. */
  proposal(id: string): unknown
  interaction(id: string): FormInteraction | undefined
  /** Creates or returns the stage's system-authored form under this key; the host verifies the capability. */
  openProposalForm(input: ProposalForm): { id: string; status: string; response: ResponseValues | null; requestKey: string }
  cancelInteraction(id: string): void
  /** Verifies the stage capability and returns the visit that owns it. */
  stageOwner(capability: StageAttemptCapability): { nodeId: string; visitId: string }
  decodeImage(bytes: Buffer): { mime: string; width: number; height: number } | null
  shrinkImage(bytes: Buffer, options: { maxBytes: number; sizes: readonly number[]; mimes?: readonly string[] }): Promise<{ mime: string; bytes: Buffer } | null>
  /** Tells views of this task to reload. */
  changed(taskId: string): void
}
