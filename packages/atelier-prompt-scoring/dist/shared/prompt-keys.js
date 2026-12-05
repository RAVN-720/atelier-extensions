"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PROMPT_DIMENSION_KEYS = exports.PROMPT_LAYER_KEYS = void 0;
/** The places a sentence can belong and the dimensions of a score; contracts stay types only. */
exports.PROMPT_LAYER_KEYS = ['global', 'atelier', 'project', 'workflow', 'step', 'skill', 'doc', 'schema', 'task', 'routing'];
exports.PROMPT_DIMENSION_KEYS = ['contradiction', 'layering', 'duplication', 'clarity', 'length'];
