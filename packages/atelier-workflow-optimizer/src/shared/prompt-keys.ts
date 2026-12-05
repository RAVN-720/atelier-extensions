/** The places a sentence can belong and the dimensions of a score; contracts stay types only. */
export const PROMPT_LAYER_KEYS = ['global', 'atelier', 'project', 'workflow', 'step', 'skill', 'doc', 'schema', 'task', 'routing'] as const
export const PROMPT_DIMENSION_KEYS = ['contradiction', 'layering', 'duplication', 'clarity', 'length'] as const
