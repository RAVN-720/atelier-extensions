/** A private proof for one workflow stage attempt; never persist in public domain DTOs. */
export interface StageAttemptCapability { taskId: string; visitId: string; recordId: string; token: string }
