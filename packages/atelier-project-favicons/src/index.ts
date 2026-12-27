import { createProjectFaviconService } from './project-favicon'
import type { FaviconHost } from './host'

export { createProjectFaviconService, nodeFetch } from './project-favicon'
export type { FaviconHost, FaviconProject, LocalIconCandidate, ProjectFaviconCache, ProjectResource, ProjectResourceKind } from './host'
export type { FaviconRequestInit, FaviconResponse, FetchLike, LookupLike, ResolveOptions } from './project-favicon'

type FaviconService = ReturnType<typeof createProjectFaviconService>

export function activate(context: {
  features: { register<T extends object>(id: string, implementation: T): void }
  onDispose(callback: () => void): void
}): void {
  const services = new Set<FaviconService>()
  let disposed = false
  context.onDispose(() => {
    disposed = true
    for (const service of services) service.dispose()
    services.clear()
  })
  context.features.register('project-favicons', {
    createProjectFaviconService(host: FaviconHost) {
      const service = createProjectFaviconService(host)
      if (disposed) {
        service.dispose()
        return service
      }
      const dispose = service.dispose
      service.dispose = () => { if (services.delete(service)) dispose() }
      services.add(service)
      return service
    }
  })
}
