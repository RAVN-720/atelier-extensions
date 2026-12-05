"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.lastJsonValue = lastJsonValue;
/** Index of the bracket closing the one at `start`, skipping brackets inside JSON strings; -1 when unbalanced. */
function closingIndex(text, start) {
    const stack = [];
    let inString = false;
    for (let index = start; index < text.length; index++) {
        const char = text[index];
        if (inString) {
            if (char === '\\')
                index++;
            else if (char === '"')
                inString = false;
        }
        else if (char === '"')
            inString = true;
        else if (char === '[' || char === '{')
            stack.push(char === '[' ? ']' : '}');
        else if (char === ']' || char === '}') {
            if (stack.pop() !== char)
                return -1;
            if (!stack.length)
                return index;
        }
    }
    return -1;
}
/**
 * The last complete JSON array (`[`) or object (`{`) in a model reply, or undefined. A model that corrects itself
 * writes a second value after the first, so the one that ends last wins, the outermost when several end there;
 * prose brackets such as `[where]` do not parse and are skipped.
 */
function lastJsonValue(text, open) {
    let best;
    for (let start = text.indexOf(open); start >= 0; start = text.indexOf(open, start + 1)) {
        const end = closingIndex(text, start);
        if (end < 0 || (best && end <= best.end))
            continue;
        try {
            best = { end, value: JSON.parse(text.slice(start, end + 1)) };
        }
        catch { /* not JSON: prose or a fragment */ }
    }
    return best?.value;
}
