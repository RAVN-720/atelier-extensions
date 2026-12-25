import { matchLocale } from '../../../../../../../view-ui/localized-text'
import type { PromptChoice, PromptDimensionKey, PromptIssueKind, PromptLayerKey } from '../../../../shared/contracts/workflow-prompts'

type PromptChoiceKind = PromptChoice['kind']
/** Every text of the workflow pages. Names of workflows, steps, edges and skills come from their data. */
const zhHant = {
  workflow: '流程', close: '關閉', back: '返回',
  graph: '步驟圖', prompt: '提示詞', step: '步驟', skill: '技能',
  skills: '技能', model: '模型', transitions: '轉場', performance: '成效', versions: '版本',
  start: '開始', end: '完成',
  pickSkills: '選技能', searchSkills: '搜尋技能', requiredSkill: '必用', availableSkill: '可用', unusedSkill: '不用',
  skillListFailed: '讀不到技能清單。', noMatchingSkills: '沒有符合的技能。',
  zoomIn: '放大', zoomOut: '縮小', zoom: '縮放', pan: '移動畫面', steps: '步驟', sections: '分頁',
  jumpTo: (name: string) => `跳到 ${name}`,
  summary: (steps: number, skills: number, low: number) => skills ? `${steps} 個步驟，${skills} 個技能，${low} 個可優化` : `${steps} 個步驟`,
  claude: 'Claude', codex: 'Codex', script: '程式', human: '人工',
  score: (score: number) => `${score} 分`,
  skillScore: (score: number, low: boolean) => `${score} 分${low ? '，可優化' : ''}`,
  skillRow: (score: number, low: boolean) => `${score}${low ? '，可優化' : ''}`,
  skillLabel: (name: string, score: number | null) => score === null ? name : `${name}，評分 ${score}`,
  noSkills: '程式不用技能', wait: '等待', waitAll: '全部前置', waitAny: '任一前置',
  anAgent: 'agent', you: '你', agentOf: (step: string) => `${step}的 agent`, fromChat: (title: string) => `對話：${title}`,
  added: (actor: string, skill: string) => `${actor} 新增了「${skill}」`, addedNext: '下一次開始這一步才會用到',
  workflowPrompt: '流程提示詞', stepPrompt: '步驟提示詞', scriptStep: '程式步驟',
  everyStep: '每個步驟都會收到', stepReceives: (name: string) => `${name}這一步收到`, scriptRuns: '程式執行，不經過模型',
  workspace: '工作區', extension: (name: string) => `擴充：${name}`, extensionVersion: (name: string, version: string) => `擴充：${name} ${version}`,
  overridden: '已覆寫', boundBy: (steps: string[]) => `${steps.join('、')}綁定`,
  revision: (rev: number) => `r${rev}`, overrideRevision: (rev: number) => `覆寫 r${rev}`, extensionRevision: (version: string) => `擴充 ${version}`,
  justNow: '剛剛', restore: '還原到這一版',
  extensionChanged: (name: string, version: string) => `擴充：${name} ${version} 改了這個技能`, overrideStays: '你們的覆寫照用',
  keepOverride: '留著覆寫', adopt: (version: string) => `改用 ${version}`, merge: '合併',
  conflict: '別人剛改過這個技能，已換成最新的內容。',
  tier: '模型等級', main: '主力', light: '輕量', pinned: '指定', pickModel: '選一個模型',
  assignee: '執行者', account: '帳號', accountOrder: '依順序', effort: '思考程度', effortDefault: '跟預設',
  comesIn: '進來', always: '一定會走',
  thisStep: '這一步', wholeWorkflow: '整個流程', samples: '有效樣本',
  offline: '離線', failed: '存不進去，已換回原來的值。', modelUnread: '讀不到模型設定。', loadFailed: '讀不到這個流程。', gone: '找不到這個流程。', retry: '重試',
  editStructure: '編輯結構', rowActions: (name: string) => `${name} 的操作`,
  issue: { layering: '分層', contradiction: '矛盾', duplication: '重複', clarity: '清楚' } as Record<PromptIssueKind, string>,
  dimension: { contradiction: '矛盾', layering: '分層', duplication: '重複', clarity: '清楚', length: '長度' } as Record<PromptDimensionKey, string>,
  scoreName: '評分', language: '語言', original: '原文',
  sentence: '這一句', selection: '選取的文字', moveTo: (layer: string) => `移到${layer}`, otherLayers: '移到其他層', newSkill: '新技能', keep: '留著', edit: '編輯', remove: '刪除', done: '完成', cancel: '取消',
  askHow: '要怎麼調整？', askWhole: '整份要怎麼調整？', sendToAgent: '交給 agent', takeOff: '拿掉',
  askSentence: '告訴 agent 這一句要怎麼調整', askSelection: '告訴 agent 選取的文字要怎麼調整', askPrompt: '告訴 agent 整份要怎麼調整', editSentence: '編輯這一句', editSelection: '編輯選取的文字', editPrompt: '編輯提示詞',
  optimize: '優化', optimizing: '正在改寫', apply: (before: number | null, after: number | null) => before === null || after === null ? '套用' : `套用（${before} → ${after}）`, applied: '已套用', discard: '捨棄',
  plan: ({ mine, automatic, waiting }: { mine: number; automatic: number; waiting: number }) => [mine && `${mine} 項照你的決定`, automatic && `${automatic} 項自動`, waiting && `${waiting} 項要你決定`].filter(Boolean).join('，'),
  skipped: (count: number) => `${count} 項沒有改`, promptConflict: '別人剛改過，已換成最新的內容。', draftBehind: '這份提示詞有了新版本。劃掉的是現在的文字，綠色是你的。', keepEdit: '用我的', discardEdit: '捨棄編輯', promptFailed: '存不進去，請再試一次。', optimizeFailed: '優化失敗，請再試一次。', promptWaiting: '連不上，恢復連線後會存好。', draftUntranslated: '這份編輯是用你的語言寫的，有譯文才能繼續編輯。', promptUnread: '讀不到這份提示詞。', answered: '優化已經改寫過', promptRefused: (message: string) => `存不進去：${message}`, draftMet: '這份編輯在別的視窗或裝置也改過。頁面上是那一份，你這裡寫的還留著。', sentenceChanged: '這一句已經改了', sentenceUnsure: '同樣的句子不只一處', choiceRefused: '存不進去', decidedElsewhere: '這一句在別處有了別的決定', lostWords: '寫到一半的字', toWhole: '交給整份', throwAway: '丟掉', goOn: '繼續寫', nthSentence: (nth: number) => `第 ${nth} 句`, rescue: (quote: string, words: string, part: 'ask' | 'edit') => !quote ? words : part === 'edit' ? `「${quote}」改成：${words}` : `「${quote}」：${words}`, unread: (count: number) => `這台裝置上有 ${count} 筆沒送出的資料讀不出來。`, bothChanged: '兩邊都改過這幾處', mineHere: '你的', theirsHere: '現在的', currentHere: '目前提示詞', removedHere: '（刪掉）', versionsUnread: '讀不到版本。', mineKept: '你這裡寫的', handedOver: '交給 @prompts', dropped: (choice: string, quote: string, reason: string) => `「${quote.length > 28 ? `${quote.slice(0, 28)}…` : quote}」的${choice}沒有留下：${reason}`, dropChoice: { move: '移動', keep: '留著', delete: '刪除', edit: '編輯', instruct: '調整' } as Record<PromptChoiceKind, string>, undo: '還原', whichLayer: '該放哪一層', here: '現在', keepHere: '留在這裡', moveThere: '移過去', closeSheet: '關閉', adjustSelection: '調整選取的文字', finishEditing: '完成編輯',
  list: '、',
  layer: { global: '全局', atelier: 'Atelier', project: '專案', workflow: '流程', step: '步驟', skill: '技能', doc: '參考文件', schema: '產出格式', task: '單一任務', routing: '路由說明' } satisfies Record<PromptLayerKey, string> as Record<PromptLayerKey, string>
}
export type WorkflowPageMessages = typeof zhHant

const en: WorkflowPageMessages = {
  workflow: 'Workflow', close: 'Close', back: 'Back',
  graph: 'Graph', prompt: 'Prompt', step: 'Step', skill: 'Skill',
  skills: 'Skills', model: 'Model', transitions: 'Exits', performance: 'Results', versions: 'Versions',
  start: 'Start', end: 'Done',
  pickSkills: 'Choose skills', searchSkills: 'Search skills', requiredSkill: 'Required', availableSkill: 'Available', unusedSkill: 'Off',
  skillListFailed: 'Cannot read the skill list.', noMatchingSkills: 'No matching skills.',
  zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoom: 'Zoom', pan: 'Pan', steps: 'Steps', sections: 'Sections',
  jumpTo: name => `Go to ${name}`,
  summary: (steps, skills, low) => skills ? `${steps} steps, ${skills} skills, ${low} to improve` : `${steps} steps`,
  claude: 'Claude', codex: 'Codex', script: 'Script', human: 'Person',
  score: score => String(score),
  skillScore: (score, low) => `${score}${low ? ', can improve' : ''}`,
  skillRow: (score, low) => `${score}${low ? ', can improve' : ''}`,
  skillLabel: (name, score) => score === null ? name : `${name}, score ${score}`,
  noSkills: 'Not for scripts', wait: 'Waits for', waitAll: 'All before', waitAny: 'Any before',
  anAgent: 'Agent', you: 'You', agentOf: step => `${step} agent`, fromChat: title => `Chat: ${title}`,
  added: (actor, skill) => `${actor} added "${skill}"`, addedNext: 'Used from the next run of this step',
  workflowPrompt: 'Workflow prompt', stepPrompt: 'Step prompt', scriptStep: 'Script step',
  everyStep: 'Every step receives it', stepReceives: name => `${name} receives it`, scriptRuns: 'Runs as a script, without a model',
  workspace: 'Workspace', extension: name => `Extension: ${name}`, extensionVersion: (name, version) => `Extension: ${name} ${version}`,
  overridden: 'Overridden', boundBy: steps => `Bound by ${steps.join(', ')}`,
  revision: rev => `r${rev}`, overrideRevision: rev => `Own r${rev}`, extensionRevision: version => `Ext. ${version}`,
  justNow: 'Just now', restore: 'Restore this version',
  extensionChanged: (name, version) => `Extension ${name} ${version} changed this skill`, overrideStays: 'Your override is still in use',
  keepOverride: 'Keep override', adopt: version => `Use ${version}`, merge: 'Merge',
  conflict: 'Someone changed this skill; the latest text is shown.',
  tier: 'Model level', main: 'Main', light: 'Light', pinned: 'Named', pickModel: 'Choose a model',
  assignee: 'Runs as', account: 'Account', accountOrder: 'In order', effort: 'Effort', effortDefault: 'Default',
  comesIn: 'Comes in', always: 'Always',
  thisStep: 'This step', wholeWorkflow: 'Workflow', samples: 'Samples',
  offline: 'Offline', failed: 'Could not save; the previous value is back.', modelUnread: 'Could not read model settings.', loadFailed: 'Could not read this workflow.', gone: 'This workflow does not exist.', retry: 'Retry',
  editStructure: 'Edit structure', rowActions: name => `Actions for ${name}`,
  issue: { layering: 'Layer', contradiction: 'Conflict', duplication: 'Repeat', clarity: 'Unclear' },
  dimension: { contradiction: 'Conflicts', layering: 'Layers', duplication: 'Repeats', clarity: 'Clarity', length: 'Length' },
  scoreName: 'Score', language: 'Language', original: 'Original',
  sentence: 'This sentence', selection: 'Selected text', moveTo: layer => layer ? `To ${layer}` : 'Move', otherLayers: 'Move elsewhere', newSkill: 'New skill', keep: 'Keep', edit: 'Edit', remove: 'Delete', done: 'Done', cancel: 'Cancel',
  askHow: 'How should it change?', askWhole: 'How should the whole prompt change?', sendToAgent: 'Send to the agent', takeOff: 'Remove',
  askSentence: 'Tell the agent how to change this sentence', askSelection: 'Tell the agent how to change the selected text', askPrompt: 'Tell the agent how to change the whole prompt', editSentence: 'Edit this sentence', editSelection: 'Edit the selected text', editPrompt: 'Edit the prompt',
  optimize: 'Improve', optimizing: 'Rewriting', apply: (before, after) => before === null || after === null ? 'Apply' : `Apply (${before} → ${after})`, applied: 'Applied', discard: 'Discard',
  plan: ({ mine, automatic, waiting }) => [mine && `${mine} as you decided`, automatic && `${automatic} automatic`, waiting && `${waiting} for you to decide`].filter(Boolean).join(', '),
  skipped: count => `${count} not changed`, promptConflict: 'Someone changed it; the latest text is shown.', draftBehind: 'There is a newer version. Struck text is the current one; green is yours.', keepEdit: 'Use mine', discardEdit: 'Discard edit', promptFailed: 'Could not save; please try again.', optimizeFailed: 'It failed; please try again.', promptWaiting: 'No connection; it is saved once there is one.', draftUntranslated: 'This edit is in your language; it can go on once there is a translation.', promptUnread: 'Could not read this prompt.', answered: 'Already rewritten', promptRefused: message => `Could not save: ${message}`, draftMet: 'This edit was changed in another window or on another device. The page shows that one; what you wrote here is kept.', sentenceChanged: 'This sentence has changed', sentenceUnsure: 'This sentence stands in more than one place', choiceRefused: 'Could not save', decidedElsewhere: 'Something else was decided about it elsewhere', lostWords: 'Half-written words', toWhole: 'For the whole prompt', throwAway: 'Discard', goOn: 'Go on', nthSentence: nth => `Sentence ${nth}`, rescue: (quote, words, part) => !quote ? words : part === 'edit' ? `Change "${quote}" to: ${words}` : `"${quote}": ${words}`, unread: count => `${count} unsent entries on this device could not be read.`, bothChanged: 'Both changed these places', mineHere: 'Yours', theirsHere: 'Current', currentHere: 'Current prompt', removedHere: '(removed)', versionsUnread: 'Could not read the versions.', mineKept: 'What you wrote here', handedOver: 'Handed to @prompts', dropped: (choice, quote, reason) => `${choice} of "${quote.length > 48 ? `${quote.slice(0, 48)}…` : quote}" was not kept: ${reason}`, dropChoice: { move: 'The move', keep: 'The keep', delete: 'The deletion', edit: 'The edit', instruct: 'The request' }, undo: 'Undo', whichLayer: 'Where it belongs', here: 'Now', keepHere: 'Keep here', moveThere: 'Move', closeSheet: 'Close', adjustSelection: 'Change the selected text', finishEditing: 'Done editing',
  list: ', ',
  layer: { global: 'Global', atelier: 'Atelier', project: 'Project', workflow: 'Workflow', step: 'Step', skill: 'Skill', doc: 'Reference', schema: 'Output format', task: 'One task', routing: 'Routing' }
}

const CATALOG = { 'zh-Hant': zhHant, en }
/** The reader's language; Traditional Chinese, the language the pages are written in, when neither fits. */
export function pageLocale(locales: readonly string[]): keyof typeof CATALOG {
  return (matchLocale(Object.keys(CATALOG), locales) ?? 'zh-Hant') as keyof typeof CATALOG
}
export const pageMessages = (locales: readonly string[]): WorkflowPageMessages => CATALOG[pageLocale(locales)]

const SCRIPTS: Record<string, string> = { zh: '中文', en: 'English', ja: '日本語', ko: '한국어' }
/** A language by its own name, for the switch between the reader's language and the original. */
export function languageName(locale: string | null): string {
  if (!locale) return ''
  const language = locale.split('-')[0].toLowerCase()
  return SCRIPTS[language] ?? new Intl.DisplayNames([locale], { type: 'language' }).of(language) ?? locale
}
