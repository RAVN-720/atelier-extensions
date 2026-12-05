export { createProjectFaviconService, nodeFetch } from './project-favicon';
export type { FaviconHost, FaviconProject, LocalIconCandidate, ProjectFaviconCache, ProjectResource, ProjectResourceKind } from './host';
export type { FaviconRequestInit, FaviconResponse, FetchLike, LookupLike, ResolveOptions } from './project-favicon';
export declare function activate(context: {
    features: {
        register<T extends object>(id: string, implementation: T): void;
    };
    onDispose(callback: () => void): void;
}): void;
