import type { WorkflowEdge } from './contracts/workflows'
import { resolveText, type LocaleTexts, type LocalizedTexts } from '../../../../../view-ui/localized-text'

/** Display names of workflow content, resolved from its localized texts. */

export const workflowName = (workflow: { name: string } & LocalizedTexts, locales: readonly string[]): string =>
  resolveText('name', workflow.name, workflow, locales).text
export const workflowDescription = (workflow: { description: string | null } & LocalizedTexts, locales: readonly string[]): string | null =>
  resolveText('description', workflow.description, workflow, locales).text
export const stepName = (node: { name: string } & LocalizedTexts, locales: readonly string[]): string =>
  resolveText('name', node.name, node, locales).text

/** What a person reads on an edge; the raw label when no name fits, null when there is neither. */
export const edgeName = (edge: Pick<WorkflowEdge, 'label'> & { names?: LocaleTexts }, locales: readonly string[]): string | null =>
  resolveText('name', edge.label || null, { texts: { name: edge.names ?? {} } }, locales).text

/** What a person reads for a branch condition of a stage (`branchNames` next to `branchOptions`). */
export const branchName = (condition: string, branchNames: Record<string, LocaleTexts> | undefined, locales: readonly string[]): string =>
  edgeName({ label: condition, names: branchNames && Object.hasOwn(branchNames, condition) ? branchNames[condition] : {} }, locales) ?? condition

/** Names per branch condition of one node's exits. A parallel fan-out shares a
 * label; its first edge (creation order, then id) that has a name speaks for it. */
export function branchNamesOf(exits: ReadonlyArray<Pick<WorkflowEdge, 'id' | 'label' | 'createdAt'> & { names?: LocaleTexts }>): Record<string, LocaleTexts> {
  const result: Record<string, LocaleTexts> = {}
  for (const edge of [...exits].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))) {
    if (edge.label && !Object.hasOwn(result, edge.label) && Object.keys(edge.names ?? {}).length) result[edge.label] = edge.names!
  }
  return result
}
