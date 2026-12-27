import type { WorkflowGrowthDetail } from '@atelier-shared/workflow-growth'
const flag=(on:boolean)=>on?'':undefined
/** The last scored runs of the step, 100 at the top line and 0 at the bottom one. */
export function scoreLine(growth: WorkflowGrowthDetail | null, nodeId: string): string {
  const scores = (growth?.evaluations ?? []).filter(item => item.nodeId === nodeId && item.score !== null).slice(-20).map(item => item.score!)
  return scores.length < 2 ? '' : `M${scores.map((score, index) => `${+(380 * index / (scores.length - 1)).toFixed(1)} ${+(120 - score * .9).toFixed(1)}`).join(' ')}`
}

export function PerformanceTab({ on, growth, step, text }: { on:boolean; growth: WorkflowGrowthDetail | null; step:{id:string}; text:Record<string,string> }) {
  const stage = growth?.stages.find(item => item.nodeId === step.id), line = scoreLine(growth, step.id)
  const figures = [[stage?.score, text.thisStep], [growth?.progress.score, text.wholeWorkflow], [stage?.score === null ? null : stage?.samples, text.samples]] as const
  return <section className="wfp-tab" data-in={flag(on)} inert={!on || undefined} aria-label={text.performance}><h2>{text.performance}</h2>
    <div className="wfp-figures">{figures.map(([value, name]) => value !== null && value !== undefined && <div key={name}><b>{value}</b><small>{name}</small></div>)}</div>
    {line && <svg viewBox="0 0 380 150" preserveAspectRatio="none" className="wfp-chart" aria-hidden="true"><g><path d="M0 30H380M0 75H380M0 120H380"/></g><path className="wfp-chart-line" pathLength={1} d={line}/></svg>}
  </section>
}
