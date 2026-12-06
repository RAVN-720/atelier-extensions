"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.instructionWriteReason = instructionWriteReason;
/** Optional rescore trigger selection; the host owns the durable queue. */
const INSTRUCTION_FIELDS = {
    'workflow.nodeUpdate': ['goal', 'role'], 'workflow.update': ['description'], 'project.update': ['description', 'instructions']
};
function instructionWriteReason(path, input) {
    const fields = INSTRUCTION_FIELDS[path];
    return fields && input && typeof input === 'object' && fields.some(field => Object.hasOwn(input, field)) ? 'instructions_changed' : null;
}
