import type { TimeboxHost } from './host'
import type { TimeboxStore } from './timebox-store'
import type { TimeboxScheduleRules } from './timebox-schedule-rules'
import type { TimeboxCommands } from './timebox'
import type { TimeboxProcedures } from '../shared/contracts/timebox'
import type { TimeboxSettings } from '../shared/timebox-rules'

type Input<K extends keyof TimeboxProcedures> = TimeboxProcedures[K]['input']

export function createTimeboxHandlers(host: TimeboxHost, commands: TimeboxCommands, store: TimeboxStore, rules: TimeboxScheduleRules) {
  const { ValidationError } = host
  const { saveTimeboxSettings } = store
  const { timeboxRemoveScheduleRule, timeboxSaveScheduleRule, timeboxScheduleRules } = rules
  const {
    timeboxAddItem, timeboxApplyReplan, timeboxCommitPlan, timeboxComplete, timeboxDay, timeboxDayView,
    timeboxDiscardReplan, timeboxExtend, timeboxGuessItem, timeboxNow, timeboxPlanningDraft, timeboxPullFragment,
    timeboxReclassify, timeboxRemoveBlock, timeboxReport, timeboxResizeBlock, timeboxStartNext
  } = commands

  /** Rejected settings or calendar setup is the caller's to fix, never a backlog task. */
  async function asValidation<T>(operation: () => T | Promise<T>): Promise<T> {
    try { return await operation() }
    catch (error) {
      if (error instanceof ValidationError) throw error
      throw new ValidationError(error instanceof Error ? error.message : '時間盒設定失敗。')
    }
  }

  const timeboxHandlers = {
    'timebox.planningDraft': (input?: Input<'timebox.planningDraft'>) => timeboxPlanningDraft(input),
    'timebox.commitPlan': (input: Input<'timebox.commitPlan'>) => timeboxCommitPlan(input),
    'timebox.day': (input?: Input<'timebox.day'>) => timeboxDay(input),
    'timebox.now': () => timeboxNow(),
    'timebox.complete': (input: Input<'timebox.complete'>) => timeboxComplete(input),
    'timebox.extend': (input: Input<'timebox.extend'>) => timeboxExtend(input),
    'timebox.report': (input: Input<'timebox.report'>) => timeboxReport(input),
    'timebox.applyReplan': (input: Input<'timebox.applyReplan'>) => timeboxApplyReplan(input),
    'timebox.discardReplan': (input: Input<'timebox.discardReplan'>) => timeboxDiscardReplan(input),
    'timebox.startNext': () => timeboxStartNext(),
    'timebox.pullFragment': (input: Input<'timebox.pullFragment'>) => timeboxPullFragment(input),
    'timebox.reclassify': (input: Input<'timebox.reclassify'>) => timeboxReclassify(input),
    'timebox.guessItem': (input: Input<'timebox.guessItem'>) => timeboxGuessItem(input),
    'timebox.dayView': (input: Input<'timebox.dayView'>) => timeboxDayView(input),
    'timebox.addItem': (input: Input<'timebox.addItem'>) => timeboxAddItem(input),
    'timebox.resizeBlock': (input: Input<'timebox.resizeBlock'>) => timeboxResizeBlock(input),
    'timebox.removeBlock': (input: Input<'timebox.removeBlock'>) => timeboxRemoveBlock(input),
    // The 排程規則 view; agents edit the same rules over /call (author defaults to agent there).
    'timebox.scheduleRules': () => timeboxScheduleRules(),
    'timebox.saveScheduleRule': (input: Input<'timebox.saveScheduleRule'>) => timeboxSaveScheduleRule(input),
    'timebox.removeScheduleRule': (input: Input<'timebox.removeScheduleRule'>) => timeboxRemoveScheduleRule(input),
    'timebox.saveSettings': (input: Partial<TimeboxSettings>) => asValidation(() => saveTimeboxSettings(input))
  }

  return timeboxHandlers
}
