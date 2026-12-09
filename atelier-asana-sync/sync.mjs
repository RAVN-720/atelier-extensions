import { asanaClient } from './client.mjs'
import { importAssigned } from './import.mjs'

export async function runSync({ config, call, token, dryRun = true, network = fetch }) {
  if (!/^\d+$/.test(config.workspaceGid) || (!config.assigneeGid && !config.assigneeEmail)) {
    throw new Error('Configure an Asana workspace and verified assignee')
  }
  const asana = asanaClient(token, network)
  const user = await asana.get('/users/me', { opt_fields: 'gid,email,workspaces.gid' })
  if (typeof user?.gid !== 'string' || !/^\d+$/.test(user.gid)
      || !user.workspaces?.some(workspace => workspace.gid === config.workspaceGid)
      || (config.assigneeGid && config.assigneeGid !== user.gid)
      || (config.assigneeEmail && user.email?.toLowerCase() !== config.assigneeEmail.toLowerCase())) {
    throw new Error('Asana account or workspace does not match the configured scope')
  }
  const result = await importAssigned({
    asana, call, config: { ...config, assigneeGid: user.gid }, dryRun, limit: config.limit ?? 20
  })
  return { import: result }
}
