/**
 * Design mocks of one task: per page, the version the user approved (`current`)
 * and the options of a proposal still waiting for them (`candidate`).
 * Superseded versions are deleted, never kept as history. These shapes match
 * the host's `design.list`, `design.image` and `agent.proposeDesign` results.
 */
export type DesignMockStatus = 'candidate' | 'current'
export type DesignMockMime = 'image/png' | 'image/jpeg' | 'image/webp'

export interface DesignMockView {
  id: string
  page: string
  /** A/B/… for the options of one proposal; null for a single image. */
  label: string | null
  caption: string | null
  status: DesignMockStatus
  /** The interaction id of the proposal that brought this image; null for a direct set. */
  proposalId: string | null
  mimeType: DesignMockMime
  width: number
  height: number
  bytes: number
  /** Changes whenever the image bytes change; key image caches by it. */
  sha256: string
  createdAt: number
  updatedAt: number
}

export interface DesignMockPage {
  page: string
  current: DesignMockView | null
  /** Options waiting for the user's choice, in label order. */
  candidates: DesignMockView[]
}

export interface DesignMockList {
  taskId: string
  /** Pages in the order their first image arrived. Empty when the task has no mocks. */
  pages: DesignMockPage[]
  /** Changes whenever any page, image or status changes. */
  revision: string
}

export type DesignMockImageSize = 'preview' | 'full'

export interface DesignMockImage {
  id: string
  sha256: string
  size: DesignMockImageSize
  mimeType: string
  dataBase64: string
}

/** What the agent learns about one page after the user answers a proposal. */
export interface DesignProposalOutcome {
  page: string
  decision: 'chosen' | 'revise'
  label: string | null
  /** The protected copy of the chosen image; null when revising or already replaced. */
  path: string | null
  feedback: string | null
}

export type ResponseValues = Record<string, string | boolean | null | string[]>

/** Proof of the calling stage attempt; the host verifies it. */
export interface StageAttemptCapability { taskId: string; visitId: string; recordId: string; token: string }

export interface ProposeDesignInput extends StageAttemptCapability {
  nodeId: string
  arrivedAt: number
  key: string
  question?: string | null
  page?: string
  images?: unknown[]
  pages?: Array<{ page: string; images: unknown[] }>
}

export interface ProposeDesignResult {
  id: string
  status: 'pending' | 'answered' | 'cancelled'
  response: ResponseValues | null
  outcome?: DesignProposalOutcome[]
}
