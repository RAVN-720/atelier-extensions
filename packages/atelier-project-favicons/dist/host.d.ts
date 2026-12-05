export type ProjectResourceKind = 'repo' | 'website' | 'deploy' | 'docs' | 'design' | 'tracker' | 'other';
export interface ProjectResource {
    kind: ProjectResourceKind;
    url: string | null;
    path: string | null;
    sortOrder: number;
}
export interface ProjectFaviconCache {
    faviconUrl: string | null;
    faviconSourceUrl: string | null;
    faviconFetchedAt: number | null;
}
export interface FaviconProject extends ProjectFaviconCache {
    id: string;
    name: string;
    color: string | null;
    directory: string | null;
    iconPath: string | null;
}
type LocalIconTier = 'logo' | 'icon' | 'avatar';
export interface LocalIconCandidate {
    path: string;
    tier: LocalIconTier;
    score: number;
}
export interface FaviconHost {
    readProject(projectId: string): FaviconProject | null | undefined;
    listProjects(): FaviconProject[];
    readResources(projectId: string): ProjectResource[];
    writeCache(projectId: string, cache: ProjectFaviconCache): void;
    invalidateCache(projectId: string): void;
    changed(projectId: string): void;
    generateProjectMonogramIcon(name: string, color: string | null | undefined): string;
    iconSourceKind(source: string | null | undefined): 'none' | 'monogram' | 'file' | 'avatar' | 'vendor' | 'web';
    isPixelProject(project: Pick<FaviconProject, 'name' | 'directory'>): boolean;
    isVendorBrandPath(path: string): boolean;
    monogramSourceKey(name: string, color: string | null | undefined): string;
    projectIconRoots(directory: string | null, resources: readonly ProjectResource[]): string[];
    findLocalIconCandidates(roots: readonly string[]): LocalIconCandidate[];
    candidatesOfTier(candidates: readonly LocalIconCandidate[], tier: LocalIconTier): LocalIconCandidate[];
    readLocalIconFile(path: string): Promise<string | null>;
    readPinnedProjectIcon(path: string, roots: readonly string[]): Promise<{
        url: string;
        path: string;
    } | null>;
    decodePaintableIcon(bytes: Uint8Array, declaredMime?: string | null): Promise<unknown>;
}
export {};
