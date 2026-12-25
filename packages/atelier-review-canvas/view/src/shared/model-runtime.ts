import viewCatalog from '../../../messages.compiled.json'
import { compiledMessages } from '../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
/**
 * The one rule for model names.
 *
 * Model ids are free-form — new ones ship faster than this file can, so an
 * unrecognised id is allowed through rather than blocked. What is worth
 * catching is the id that plainly belongs to the *other* CLI: `claude` will
 * never serve `gpt-5.6-sol`, and that mistake is otherwise invisible until a
 * stage runs. The other is text no CLI takes as a name.
 */

export type ModelRuntime = 'claude' | 'codex'

/** Also written into the agent workflow CLI, which has no imports. */
export const CLAUDE_MODEL = /^claude[-.]|^(opus|sonnet|haiku)(?:$|[-.\d])|[-.](opus|sonnet|haiku)[-.\d]/
export const CODEX_MODEL = /^(gpt|codex|o[134])[-.\d]/
export const MODEL_NAME = /^(?!(?:main|light)$)[a-z0-9][\w.:/@[\]-]{0,199}$/i
/** A tier is never a model name, however it is spelled: it would run as a model nobody has. */
export const MODEL_TIER_NAME = /^(?:main|light)$/i

export function modelRuntime(model: string): ModelRuntime | null {
  const id = model.trim().toLowerCase()
  if (CLAUDE_MODEL.test(id)) return 'claude'
  if (CODEX_MODEL.test(id)) return 'codex'
  return null
}

/** A human-readable reason the model cannot run on this stage, or null. */
export function modelRuntimeMismatch(
  assigneeType: string,
  model: string | null | undefined,
  /** How to name the field in the message, e.g. "Fallback model". */
  label = 'Model'
): string | null {
  if (!model) return null
  if (assigneeType !== 'claude' && assigneeType !== 'codex') return null
  if (MODEL_TIER_NAME.test(model.trim())) return `${label} "${model.trim()}" is a tier, not a model name`
  if (!MODEL_NAME.test(model.trim())) return `${label} "${model.trim().slice(0, 80)}" is not a model name`
  const belongs = modelRuntime(model)
  if (!belongs || belongs === assigneeType) return null
  return `${label} "${model.trim()}" is a ${belongs} model, but this stage runs on the ${assigneeType} CLI`
}

/** The same rule in the settings' words. */
export function modelNameError(vendor: ModelRuntime, model: string): string | null {
  const name = model.trim()
  if (MODEL_TIER_NAME.test(name)) return msg`${name} 不是模型名稱，請直接選主力或輕量。`
  if (!MODEL_NAME.test(name)) return uiText('模型名稱只能用英數字和 . : / @ _ - [ ]。')
  const belongs = modelRuntime(name)
  return belongs && belongs !== vendor ? msg`${name} 是 ${belongs === 'claude' ? 'Claude' : 'Codex'} 的模型，不能用在 ${vendor === 'claude' ? 'Claude' : 'Codex'}。` : null
}
