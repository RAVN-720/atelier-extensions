/**
 * The last complete JSON array (`[`) or object (`{`) in a model reply, or undefined. A model that corrects itself
 * writes a second value after the first, so the one that ends last wins, the outermost when several end there;
 * prose brackets such as `[where]` do not parse and are skipped.
 */
export declare function lastJsonValue(text: string, open: '[' | '{'): unknown;
