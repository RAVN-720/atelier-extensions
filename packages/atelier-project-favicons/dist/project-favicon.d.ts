import type { FaviconHost } from './host';
/** A response body, however the fetch implementation chooses to hand it over. */
type BodyLike = AsyncIterable<Uint8Array> | {
    getReader(): {
        read(): Promise<{
            done: boolean;
            value?: Uint8Array;
        }>;
        cancel?(): unknown;
        releaseLock?(): void;
    };
} | null | undefined;
export interface FaviconResponse {
    ok: boolean;
    status: number;
    url?: string;
    headers: {
        get(name: string): string | null;
    };
    body?: BodyLike;
    arrayBuffer(): Promise<ArrayBuffer>;
}
export interface FaviconRequestInit {
    signal?: AbortSignal;
    redirect?: 'manual' | 'follow';
    /**
     * The only addresses this request may connect to: the ones the caller has
     * already vetted for this hop. The transport resolves nothing itself.
     */
    addresses?: string[];
}
export type FetchLike = (url: string, init?: FaviconRequestInit) => Promise<FaviconResponse>;
/** DNS stand-in, so the SSRF guard can be exercised without a real resolver. */
export type LookupLike = (hostname: string) => Promise<{
    address: string;
}[]>;
/**
 * The transport a favicon fetch actually uses. Deliberately not `globalThis.fetch`:
 * that one resolves the hostname itself inside the socket, which would undo the
 * pinning, and it follows redirects without asking. This connects only to
 * `init.addresses`, follows nothing, and still presents the real hostname so the
 * `Host` header and TLS SNI stay correct.
 */
export declare const nodeFetch: FetchLike;
export interface ResolveOptions {
    fetchImpl?: FetchLike;
    lookupImpl?: LookupLike;
    now?: number;
}
export declare function createProjectFaviconService(host: FaviconHost): {
    resolveProjectFavicon: (projectId: string, options?: ResolveOptions) => Promise<string | null>;
    refreshProjectFavicons: (options?: ResolveOptions) => Promise<number>;
    scheduleProjectFaviconRefresh: (projectId: string, options?: ResolveOptions) => void;
    startProjectFaviconLoop: (options?: ResolveOptions) => () => void;
    dispose(): void;
};
export {};
