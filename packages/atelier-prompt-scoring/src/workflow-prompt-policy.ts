import type Database from 'better-sqlite3'
import type { StoredPrompt } from './workflow-contracts'
export const VIEWED_MS = 30 * 60_000
export const viewedPrompts = new Map<string,number>()
export const policy = {
 judge: {available:true}, scoringNow: new Set<string>(),
 noteViewed(key:string,now=Date.now()) {
  const last=viewedPrompts.get(key)??0;viewedPrompts.delete(key);viewedPrompts.set(key,now)
  for(const [old,at] of viewedPrompts){if(now-at<=VIEWED_MS&&viewedPrompts.size<=200)break;viewedPrompts.delete(old)}
  return now-last>10*60_000
 },
 scorable(db:Database.Database,prompt:StoredPrompt,{workflowId,nodeId}:{workflowId:string|null;nodeId:string|null}) {
  if(!workflowId||!prompt.text.trim()||(prompt.kind==='skill'&&!nodeId))return false
  if(!db.prepare("SELECT 1 FROM workflows WHERE id = ? AND status = 'active' AND origin = 'library'").get(workflowId))return false
  return prompt.kind!=='step'||!!db.prepare("SELECT 1 FROM workflow_nodes WHERE id = ? AND assignee_type IN ('claude', 'codex')").get(prompt.id)
 }
}
