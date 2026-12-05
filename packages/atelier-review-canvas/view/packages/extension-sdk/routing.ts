/** Host-projected routing candidates. No credentials or creation authority. */
export interface RoutingProject { id: string; name: string; description: string | null; lastTaskAt: number | null }
export interface RoutingWorkflow { id: string; name: string; description: string | null; appliesToAllProjects: boolean; projectIds: string[]; status: string }
export interface RoutingInput {
  text: string; imageText?: string; taskOnly?: boolean; selectedProjectId?: string
  projects: RoutingProject[]; workflows: RoutingWorkflow[]
}
export interface RoutingDecision { kind: 'chat' | 'workflow'; projectId: string | null; workflowId: string | null; model: string }
export interface RoutingQuestion { type: 'choice'; instructions: string; criteria: Record<string, unknown> }
export interface RoutingRequest { state: unknown; questions: Record<string, RoutingQuestion> }
export interface RoutingPolicy { intents: readonly string[]; criteria: Record<string, string>; nonDevelopmentWorkflowRule: string }
export type RoutingDecide = (input: RoutingRequest) => Promise<Record<string, string>>
export interface RoutingProvider { route(input: RoutingInput, decide: RoutingDecide, policy: RoutingPolicy): Promise<RoutingDecision> }
